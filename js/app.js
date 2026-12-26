// js/app.js — DriveThru v3 Controller (Zero-Knowledge Google Drive + Hardened UX)
(() => {
    const CFG = window.DRV_CONFIG;
    let tokenClient = null;
    let googleReady = false;
    let driveFolderId = null;
    let activeTab = 'all';
    let driveFiles = [];
    let cacheMeta = [];
    let stealthClicks = 0;

    // Modal state
    let modalMode = 'upload'; // upload | decrypt | plainzip
    let modalBusy = false;
    let pendingFiles = [];
    let activeFile = null;
    let deleteTarget = null;

    // Gallery / Lightbox state
    let galleryMedia = [];
    let filteredMedia = [];
    let activeFilter = 'all';
    let lbIndex = 0;
    let singlePreviewUrl = null;

    // Auto-lock timer
    let lastActivity = Date.now();
    let timerInterval = null;

    const IMAGE_MIMES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.avif': 'image/avif' };
    const VIDEO_MIMES = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.ogg': 'video/ogg', '.ogv': 'video/ogg' };

    const $ = (id) => document.getElementById(id);

    function toast(msg, type = 'success') {
        const cont = $('toast-container');
        const el = document.createElement('div');
        const cls = type === 'error'
            ? 'bg-rose-600 text-white'
            : (type === 'info' ? 'bg-slate-800 text-slate-100' : 'bg-emerald-600 text-white');
        el.className = `toast-in pointer-events-auto px-4 py-2.5 rounded-2xl shadow-xl text-xs font-semibold ${cls}`;
        el.textContent = msg;
        cont.appendChild(el);
        setTimeout(() => {
            el.style.opacity = '0';
            el.style.transition = 'opacity .25s';
            setTimeout(() => el.remove(), 260);
        }, 3200);
    }

    function formatBytes(n) {
        const b = Number(n) || 0;
        if (b < 1024) return `${b} B`;
        if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
        if (b < 1073741824) return `${(b / 1048576).toFixed(1)} MB`;
        return `${(b / 1073741824).toFixed(2)} GB`;
    }

    function detectMedia(name) {
        const lower = name.toLowerCase();
        for (const [ext, mime] of Object.entries(IMAGE_MIMES)) if (lower.endsWith(ext)) return { type: 'image', mime };
        for (const [ext, mime] of Object.entries(VIDEO_MIMES)) if (lower.endsWith(ext)) return { type: 'video', mime };
        return null;
    }

    function guessMime(name) {
        const lower = name.toLowerCase();
        const m = detectMedia(lower);
        if (m) return m.mime;
        if (lower.endsWith('.pdf')) return 'application/pdf';
        if (lower.endsWith('.txt') || lower.endsWith('.md')) return 'text/plain; charset=utf-8';
        return 'application/octet-stream';
    }

    // --- Optional WebP Compression before encryption ---
    async function maybeCompressImage(file) {
        if (!$('opt-compress')?.checked) return file;
        const lower = file.name.toLowerCase();
        if (!/\.(jpe?g|png|webp)$/.test(lower)) return file;
        return new Promise((resolve) => {
            const img = new Image();
            const url = URL.createObjectURL(file);
            img.onload = () => {
                URL.revokeObjectURL(url);
                let { width, height } = img;
                if (width > CFG.MAX_IMAGE_DIM || height > CFG.MAX_IMAGE_DIM) {
                    const r = Math.min(CFG.MAX_IMAGE_DIM / width, CFG.MAX_IMAGE_DIM / height);
                    width = Math.round(width * r);
                    height = Math.round(height * r);
                }
                const canvas = document.createElement('canvas');
                canvas.width = width; canvas.height = height;
                const ctx = canvas.getContext('2d');
                if (!ctx) return resolve(file);
                ctx.drawImage(img, 0, 0, width, height);
                canvas.toBlob((blob) => {
                    if (!blob || blob.size >= file.size) return resolve(file);
                    const dot = file.name.lastIndexOf('.');
                    const base = dot > 0 ? file.name.slice(0, dot) : file.name;
                    resolve(new File([blob], `${base}.webp`, { type: 'image/webp' }));
                }, 'image/webp', CFG.WEBP_QUALITY);
            };
            img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
            img.src = url;
        });
    }

    // --- Auth & Stealth ---
    function applyStealthMode() {
        if (CFG.STEALTH_ENABLED) {
            $('auth-icon').textContent = 'K8';
            $('auth-title').textContent = "Hi, I'm K8ten";
            $('auth-subtitle').textContent = 'Web Developer & Tech Enthusiast';
            $('stealth-links').classList.remove('hidden');
            $('login-box').classList.add('hidden');
        }
    }

    function showAuthScreen(message) {
        closeLightbox();
        closeGallery();
        closePwModal(true);
        $('app-header').classList.add('hidden');
        $('dashboard-container').classList.add('hidden');
        $('auth-container').classList.remove('hidden');
        $('stealth-links').classList.add('hidden');
        $('login-box').classList.remove('hidden');
        if (message) {
            $('auth-msg').textContent = message;
            $('auth-msg').classList.remove('hidden');
        }
    }

    function initGoogleOAuth() {
        try {
            tokenClient = google.accounts.oauth2.initTokenClient({
                client_id: CFG.CLIENT_ID,
                scope: CFG.OAUTH_SCOPE,
                callback: (resp) => {
                    if (resp && resp.access_token) {
                        window.DrvDrive.setToken(resp.access_token, Number(resp.expires_in || 3500));
                        onAuthenticated();
                    }
                },
            });
            googleReady = true;
        } catch (e) {
            console.error('OAuth init error:', e);
        }
    }

    function triggerLogin() {
        if (!googleReady || !tokenClient) {
            toast('Google SDK masih memuat, coba sebentar lagi.', 'error');
            return;
        }
        $('auth-msg').classList.add('hidden');
        tokenClient.requestAccessToken();
    }

    async function onAuthenticated() {
        $('auth-container').classList.add('hidden');
        $('app-header').classList.remove('hidden');
        $('dashboard-container').classList.remove('hidden');
        $('folder-label').textContent = `/${CFG.DRIVE_FOLDER_NAME}`;
        lastActivity = Date.now();
        startSessionTimer();

        try {
            driveFolderId = await window.DrvDrive.getOrCreateFolder(CFG.DRIVE_FOLDER_NAME);
            await Promise.all([refreshFiles(), refreshQuota()]);
        } catch (err) {
            if (!(err instanceof window.DrvDrive.AuthError)) {
                toast(err.message, 'error');
            }
        }
    }

    function startSessionTimer() {
        if (timerInterval) clearInterval(timerInterval);
        timerInterval = setInterval(() => {
            const rem = window.DrvDrive.getRemainingSeconds();
            const mins = Math.floor(rem / 60);
            const secs = rem % 60;
            $('session-timer').textContent = `Token ${mins}:${String(secs).padStart(2, '0')}`;
            if (rem === 0) {
                window.DrvDrive.clearToken();
                clearInterval(timerInterval);
                showAuthScreen('Token Google Drive berakhir. Silakan login kembali.');
                return;
            }
            if (CFG.AUTO_LOCK_MINUTES > 0 && Date.now() - lastActivity > CFG.AUTO_LOCK_MINUTES * 60000) {
                closeLightbox();
                closeGallery();
                toast('Galeri ditutup otomatis karena tidak ada aktivitas.', 'info');
                lastActivity = Date.now();
            }
        }, 1000);
    }

    async function refreshQuota() {
        try {
            const info = await window.DrvDrive.getStorageQuota();
            if (!info || !info.storageQuota) return;
            const q = info.storageQuota;
            const used = Number(q.usage || 0);
            const limit = Number(q.limit || 0);
            $('quota-user').textContent = info.user?.emailAddress || 'Google Drive';
            if (limit > 0) {
                const pct = Math.min(100, Math.round((used / limit) * 100));
                $('quota-text').textContent = `${formatBytes(used)} / ${formatBytes(limit)} (${pct}%)`;
                $('quota-bar').style.width = `${pct}%`;
            } else {
                $('quota-text').textContent = `${formatBytes(used)} terpakai`;
            }
        } catch { /* non-critical */ }
    }

    async function refreshFiles() {
        if (!driveFolderId) return;
        $('file-list').innerHTML = '<p class="text-center py-8 text-xs text-slate-400 animate-pulse">Memuat file dari Google Drive...</p>';
        try {
            const [files, meta] = await Promise.all([
                window.DrvDrive.listFiles(driveFolderId),
                window.DrvCache.getAllMeta(),
            ]);
            driveFiles = files;
            cacheMeta = meta;
            const cacheBytes = meta.reduce((s, m) => s + (m.size || 0), 0);
            $('cache-stats').textContent = `${formatBytes(cacheBytes)} (${meta.length} file)`;
            updateCounts();
            renderList();
        } catch (err) {
            if (!(err instanceof window.DrvDrive.AuthError)) {
                $('file-list').innerHTML = `<p class="text-center py-8 text-xs text-rose-500">${err.message}</p>`;
            }
        }
    }

    function isEncryptedFile(f) {
        const l = f.name.toLowerCase();
        return l.endsWith('.drve') || l.endsWith('.guler');
    }

    function updateCounts() {
        const enc = driveFiles.filter(isEncryptedFile).length;
        const zip = driveFiles.filter((f) => f.name.toLowerCase().endsWith('.zip')).length;
        $('cnt-all').textContent = driveFiles.length;
        $('cnt-enc').textContent = enc;
        $('cnt-zip').textContent = zip;
        document.querySelectorAll('.tab-btn').forEach((btn) => {
            const active = btn.dataset.tab === activeTab;
            btn.className = active
                ? 'tab-btn py-2 px-2 rounded-xl transition bg-white dark:bg-slate-800 text-emerald-600 dark:text-emerald-400 shadow-sm'
                : 'tab-btn py-2 px-2 rounded-xl transition text-slate-500 hover:text-slate-700 dark:hover:text-slate-300';
        });
    }

    function renderList() {
        const container = $('file-list');
        container.textContent = '';
        const q = ($('search-input').value || '').trim().toLowerCase();

        const list = driveFiles.filter((f) => {
            if (activeTab === 'enc' && !isEncryptedFile(f)) return false;
            if (activeTab === 'zip' && !f.name.toLowerCase().endsWith('.zip')) return false;
            if (q) {
                const label = (f.description || f.name).toLowerCase();
                if (!label.includes(q) && !f.name.toLowerCase().includes(q)) return false;
            }
            return true;
        });

        if (list.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'text-center py-10 text-xs text-slate-400 bg-slate-50 dark:bg-slate-950/50 rounded-2xl border border-slate-200 dark:border-slate-800/60';
            empty.textContent = 'Belum ada file di tab ini.';
            container.appendChild(empty);
            return;
        }

        list.forEach((file) => {
            const enc = isEncryptedFile(file);
            const cached = cacheMeta.some((m) => m.id === file.id && m.modifiedTime === file.modifiedTime);
            const displayName = file.appProperties?.enc_meta === '1'
                ? file.name
                : (file.description || file.name);
            const row = document.createElement('div');
            row.className = 'flex items-center justify-between gap-3 p-3 bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800/80 rounded-2xl';

            const left = document.createElement('div');
            left.className = 'flex items-center gap-3 min-w-0';

            const icon = document.createElement('div');
            icon.className = `w-9 h-9 rounded-xl flex items-center justify-center shrink-0 text-sm ${
                enc ? 'bg-amber-500/15 text-amber-500' : 'bg-sky-500/15 text-sky-500'
            }`;
            icon.textContent = enc ? '🔐' : '📦';

            const meta = document.createElement('div');
            meta.className = 'min-w-0';
            const title = document.createElement('p');
            title.className = 'text-xs font-bold truncate';
            title.textContent = displayName;
            if (file.appProperties?.enc_meta === '1') {
                title.title = 'Nama asli terenkripsi (buka dengan password)';
            }

            const sub = document.createElement('p');
            sub.className = 'text-[10px] text-slate-400 font-mono';
            sub.textContent = `${new Date(file.modifiedTime).toLocaleDateString('id-ID')} • ${formatBytes(file.size)}${cached ? ' • Offline' : ''}${file.appProperties?.enc_meta === '1' ? ' • Metadata Terenkripsi' : ''}`;

            meta.appendChild(title);
            meta.appendChild(sub);
            left.appendChild(icon);
            left.appendChild(meta);

            const right = document.createElement('div');
            right.className = 'flex items-center gap-1.5 shrink-0';

            if (cached) {
                const clr = document.createElement('button');
                clr.className = 'text-[10px] px-2 py-1.5 rounded-lg bg-slate-200/70 dark:bg-slate-800 hover:text-amber-500 font-semibold';
                clr.textContent = 'Hapus Cache';
                clr.addEventListener('click', async () => {
                    await window.DrvCache.remove(file.id);
                    toast('Cache lokal file dihapus.');
                    refreshFiles();
                });
                right.appendChild(clr);
            }

            const del = document.createElement('button');
            del.className = 'text-[10px] px-2 py-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10 font-semibold';
            del.textContent = 'Hapus';
            del.addEventListener('click', () => openDeleteModal(file, displayName));
            right.appendChild(del);

            const open = document.createElement('button');
            open.className = 'text-xs px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold transition';
            open.textContent = 'Buka';
            open.addEventListener('click', () => {
                if (enc) openDecryptModal(file, displayName);
                else openPlainZip(file);
            });
            right.appendChild(open);

            row.appendChild(left);
            row.appendChild(right);
            container.appendChild(row);
        });
    }

    // --- Modal helpers ---
    function setProgress(pct, label) {
        $('pw-progress-wrap').classList.remove('hidden');
        $('pw-bar').style.width = `${pct}%`;
        $('pw-pct').textContent = `${pct}%`;
        if (label) $('pw-status').textContent = label;
    }

    function openPwModal(mode, title, subtitle, showConfirm = false) {
        modalMode = mode;
        $('pw-title').textContent = title;
        $('pw-subtitle').textContent = subtitle;
        $('pw-input').value = '';
        $('pw-confirm').value = '';
        $('pw-confirm-wrap').classList.toggle('hidden', !showConfirm);
        $('pw-inputs').classList.toggle('hidden', mode === 'plainzip');
        $('pw-submit').classList.toggle('hidden', mode === 'plainzip');
        $('pw-error').classList.add('hidden');
        $('pw-progress-wrap').classList.add('hidden');
        $('pw-bar').style.width = '0%';
        $('pw-cancel').disabled = false;
        $('pw-submit').disabled = false;
        $('pw-modal').classList.remove('hidden');
        if (mode !== 'plainzip') setTimeout(() => $('pw-input').focus(), 40);
    }

    function closePwModal(force = false) {
        if (modalBusy && !force) return;
        modalBusy = false;
        $('pw-modal').classList.add('hidden');
    }

    function openUploadModal(files) {
        pendingFiles = Array.from(files);
        if (!pendingFiles.length) return;
        const label = pendingFiles.length === 1 ? pendingFiles[0].name : `${pendingFiles.length} file dipilih`;
        openPwModal('upload', 'Enkripsi & Upload', label, true);
    }

    function openDecryptModal(file, displayName) {
        activeFile = file;
        openPwModal('decrypt', 'Dekripsi File', displayName, false);
    }

    async function handlePwSubmit(e) {
        e.preventDefault();
        if (modalBusy) return;
        const pw = $('pw-input').value;
        $('pw-error').classList.add('hidden');

        if (!pw) {
            $('pw-error').textContent = 'Masukkan kata sandi.';
            $('pw-error').classList.remove('hidden');
            return;
        }

        if (modalMode === 'upload') {
            if (pw.length < 6) {
                $('pw-error').textContent = 'Kata sandi minimal 6 karakter.';
                $('pw-error').classList.remove('hidden');
                return;
            }
            if (pw !== $('pw-confirm').value) {
                $('pw-error').textContent = 'Konfirmasi kata sandi tidak cocok.';
                $('pw-error').classList.remove('hidden');
                return;
            }
            await runUpload(pw);
        } else if (modalMode === 'decrypt') {
            await runDecrypt(pw);
        }
    }

    async function runUpload(password) {
        modalBusy = true;
        $('pw-cancel').disabled = true;
        $('pw-submit').disabled = true;
        try {
            for (let i = 0; i < pendingFiles.length; i++) {
                const rawFile = pendingFiles[i];
                const file = await maybeCompressImage(rawFile);
                setProgress(5, `Enkripsi (${i + 1}/${pendingFiles.length}): ${file.name}`);

                const plainBytes = new Uint8Array(await file.arrayBuffer());
                const encrypted = await window.DrvCrypto.encryptBytes(plainBytes, password);

                // Encrypt real filename & mime so Google Drive sees only random .drve!
                const encMeta = await window.DrvCrypto.encryptText(
                    JSON.stringify({ name: file.name, mime: file.type || guessMime(file.name), size: file.size }),
                    password
                );

                const metadata = {
                    name: `${window.DrvCrypto.randomName(16)}.drve`,
                    mimeType: 'application/octet-stream',
                    description: encMeta,
                    appProperties: { enc_meta: '1', app: 'drvv3' },
                };

                await window.DrvDrive.uploadEncrypted(driveFolderId, encrypted, metadata, (p) => {
                    setProgress(p, `Upload (${i + 1}/${pendingFiles.length})...`);
                });
            }
            toast(`${pendingFiles.length} file terenkripsi & diunggah ke Drive!`);
            closePwModal(true);
            await Promise.all([refreshFiles(), refreshQuota()]);
        } catch (err) {
            modalBusy = false;
            $('pw-cancel').disabled = false;
            $('pw-submit').disabled = false;
            if (!(err instanceof window.DrvDrive.AuthError)) {
                $('pw-error').textContent = err.message;
                $('pw-error').classList.remove('hidden');
            }
        }
    }

    async function getEncryptedBytes(file) {
        const cached = await window.DrvCache.get(file.id);
        if (cached && cached.modifiedTime === file.modifiedTime) {
            setProgress(60, 'Memuat dari cache lokal...');
            return cached.bytes;
        }
        const bytes = await window.DrvDrive.downloadFile(file.id, (p) => {
            setProgress(Math.min(90, p), 'Mengunduh dari Google Drive...');
        });
        await window.DrvCache.put(file.id, file.name, bytes, file.modifiedTime);
        return bytes;
    }

    async function runDecrypt(password) {
        modalBusy = true;
        $('pw-cancel').disabled = true;
        $('pw-submit').disabled = true;
        try {
            const packed = await getEncryptedBytes(activeFile);
            setProgress(95, 'Mendekripsi AES-256-GCM...');
            const plainBuf = await window.DrvCrypto.decryptBytes(packed, password);

            // Decrypt real filename if stored encrypted
            let realName = activeFile.description || activeFile.name.replace(/\.(drve|guler)$/i, '');
            let realMime = guessMime(realName);
            if (activeFile.appProperties?.enc_meta === '1' && activeFile.description) {
                try {
                    const meta = JSON.parse(await window.DrvCrypto.decryptText(activeFile.description, password));
                    if (meta.name) realName = meta.name;
                    if (meta.mime) realMime = meta.mime;
                } catch { /* fallback */ }
            }

            closePwModal(true);
            await refreshFiles();

            // Open ZIP as gallery, or preview/download single file!
            if (realName.toLowerCase().endsWith('.zip') || isZipMagic(new Uint8Array(plainBuf))) {
                await openZipGallery(plainBuf, realName);
            } else {
                openSingleFilePreview(plainBuf, realName, realMime);
            }
        } catch (err) {
            modalBusy = false;
            $('pw-cancel').disabled = false;
            $('pw-submit').disabled = false;
            if (!(err instanceof window.DrvDrive.AuthError)) {
                $('pw-error').textContent = err.name === 'OperationError'
                    ? 'Password salah atau file rusak.'
                    : err.message;
                $('pw-error').classList.remove('hidden');
            }
        }
    }

    function isZipMagic(u8) {
        return u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4b && u8[2] === 0x03 && u8[3] === 0x04;
    }

    async function openPlainZip(file) {
        openPwModal('plainzip', 'Membuka Arsip ZIP', file.name, false);
        modalBusy = true;
        try {
            const bytes = await getEncryptedBytes(file);
            closePwModal(true);
            await refreshFiles();
            await openZipGallery(bytes, file.name);
        } catch (err) {
            closePwModal(true);
            if (!(err instanceof window.DrvDrive.AuthError)) toast(err.message, 'error');
        }
    }

    function openSingleFilePreview(buffer, name, mime) {
        if (singlePreviewUrl) URL.revokeObjectURL(singlePreviewUrl);
        const blob = new Blob([buffer], { type: mime });
        singlePreviewUrl = URL.createObjectURL(blob);

        const img = $('lb-img');
        const vid = $('lb-video');
        const pdf = $('lb-pdf');
        [img, vid, pdf].forEach((el) => el.classList.add('hidden'));
        $('lb-prev').classList.add('hidden');
        $('lb-next').classList.add('hidden');
        $('lb-title').textContent = name;
        $('lb-download').href = singlePreviewUrl;
        $('lb-download').download = name;
        $('lb-index').textContent = formatBytes(buffer.byteLength);

        if (mime.startsWith('image/')) {
            img.src = singlePreviewUrl; img.classList.remove('hidden');
        } else if (mime.startsWith('video/')) {
            vid.src = singlePreviewUrl; vid.classList.remove('hidden');
        } else if (mime === 'application/pdf') {
            pdf.src = singlePreviewUrl; pdf.classList.remove('hidden');
        } else {
            // Non-previewable file: trigger download directly
            const a = document.createElement('a');
            a.href = singlePreviewUrl; a.download = name; a.click();
            toast(`"${name}" didekripsi & diunduh.`);
            return;
        }
        $('lb-modal').classList.remove('hidden');
    }

    // --- ZIP Gallery ---
    function revokeGallery() {
        galleryMedia.forEach((m) => URL.revokeObjectURL(m.url));
        galleryMedia = [];
        filteredMedia = [];
    }

    async function openZipGallery(buffer, title) {
        revokeGallery();
        const zip = await JSZip.loadAsync(buffer);
        for (const [name, entry] of Object.entries(zip.files)) {
            if (entry.dir || name.startsWith('__MACOSX/')) continue;
            const info = detectMedia(name);
            if (!info) continue;
            const buf = await entry.async('arraybuffer');
            const url = URL.createObjectURL(new Blob([buf], { type: info.mime }));
            galleryMedia.push({ name, url, type: info.type });
        }
        const ic = galleryMedia.filter((m) => m.type === 'image').length;
        const vc = galleryMedia.filter((m) => m.type === 'video').length;
        $('gallery-title').textContent = title;
        $('gallery-count').textContent = `${ic} Foto • ${vc} Video`;
        setFilter('all');
        $('dashboard-container').classList.add('hidden');
        $('gallery-container').classList.remove('hidden');
    }

    function setFilter(f) {
        activeFilter = f;
        document.querySelectorAll('.filter-btn').forEach((b) => {
            b.className = b.dataset.filter === f
                ? 'filter-btn px-3 py-1.5 rounded-xl text-[11px] font-semibold bg-emerald-600 text-white'
                : 'filter-btn px-3 py-1.5 rounded-xl text-[11px] font-semibold text-slate-400 hover:text-slate-200';
        });
        filteredMedia = f === 'all' ? galleryMedia : galleryMedia.filter((m) => m.type === f);
        renderGallery();
    }

    function renderGallery() {
        const grid = $('gallery-grid');
        grid.textContent = '';
        if (!filteredMedia.length) {
            grid.innerHTML = '<p class="col-span-full text-center py-12 text-xs text-slate-400">Tidak ada media yang cocok.</p>';
            return;
        }
        filteredMedia.forEach((m, idx) => {
            const card = document.createElement('div');
            card.className = 'bg-white dark:bg-[#0f1623] border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden cursor-pointer hover:border-emerald-500 transition';
            card.addEventListener('click', () => openGalleryLightbox(idx));
            const box = document.createElement('div');
            box.className = 'aspect-square bg-slate-950 relative overflow-hidden';
            if (m.type === 'image') {
                const img = document.createElement('img');
                img.src = m.url; img.loading = 'lazy'; img.className = 'w-full h-full object-cover';
                box.appendChild(img);
            } else {
                const v = document.createElement('video');
                v.src = m.url; v.muted = true; v.preload = 'metadata'; v.className = 'w-full h-full object-cover';
                box.appendChild(v);
                const badge = document.createElement('span');
                badge.className = 'absolute top-2 right-2 text-[9px] px-1.5 py-0.5 rounded bg-black/75 text-emerald-400 font-mono font-bold';
                badge.textContent = 'VIDEO';
                box.appendChild(badge);
            }
            const cap = document.createElement('p');
            cap.className = 'p-2 text-[10px] font-mono truncate text-slate-400';
            cap.textContent = m.name;
            card.appendChild(box); card.appendChild(cap);
            grid.appendChild(card);
        });
    }

    function openGalleryLightbox(idx) {
        lbIndex = idx;
        updateGalleryLightbox();
        $('lb-modal').classList.remove('hidden');
    }

    function updateGalleryLightbox() {
        const m = filteredMedia[lbIndex];
        if (!m) return;
        const img = $('lb-img');
        const vid = $('lb-video');
        const pdf = $('lb-pdf');
        [img, vid, pdf].forEach((el) => el.classList.add('hidden'));
        vid.pause(); vid.removeAttribute('src');
        $('lb-prev').classList.remove('hidden');
        $('lb-next').classList.remove('hidden');
        $('lb-title').textContent = m.name;
        $('lb-download').href = m.url;
        $('lb-download').download = m.name.split('/').pop();
        $('lb-index').textContent = `${lbIndex + 1} / ${filteredMedia.length}`;
        if (m.type === 'video') { vid.src = m.url; vid.classList.remove('hidden'); }
        else { img.src = m.url; img.classList.remove('hidden'); }
    }

    function closeLightbox() {
        $('lb-video').pause();
        $('lb-video').removeAttribute('src');
        $('lb-img').removeAttribute('src');
        $('lb-pdf').src = '';
        $('lb-modal').classList.add('hidden');
    }

    function closeGallery() {
        closeLightbox();
        $('gallery-container').classList.add('hidden');
        if (driveFolderId) $('dashboard-container').classList.remove('hidden');
        revokeGallery();
        $('gallery-grid').textContent = '';
    }

    function openDeleteModal(file, displayName) {
        deleteTarget = file;
        $('del-filename').textContent = displayName;
        $('del-permanent').checked = false;
        $('del-modal').classList.remove('hidden');
    }

    async function confirmDelete() {
        if (!deleteTarget) return;
        const perm = $('del-permanent').checked;
        try {
            await window.DrvDrive.deleteFile(deleteTarget.id, perm);
            await window.DrvCache.remove(deleteTarget.id);
            $('del-modal').classList.add('hidden');
            toast(perm ? 'File dihapus permanen dari Drive.' : 'File dipindahkan ke Sampah Drive.');
            deleteTarget = null;
            await Promise.all([refreshFiles(), refreshQuota()]);
        } catch (err) {
            if (!(err instanceof window.DrvDrive.AuthError)) toast(err.message, 'error');
        }
    }

    // --- Wire Events ---
    document.addEventListener('DOMContentLoaded', () => {
        applyStealthMode();
        window.DrvDrive.setAuthExpiredHandler(showAuthScreen);

        $('footer-trigger').addEventListener('click', () => {
            if (!CFG.STEALTH_ENABLED) return;
            stealthClicks++;
            if (stealthClicks >= 5) {
                $('stealth-links').classList.add('hidden');
                $('login-box').classList.remove('hidden');
                stealthClicks = 0;
            }
        });

        $('btn-google-login').addEventListener('click', triggerLogin);
        $('btn-renew').addEventListener('click', triggerLogin);
        $('btn-logout').addEventListener('click', () => { window.DrvDrive.clearToken(); location.reload(); });
        $('btn-theme').addEventListener('click', () => {
            const dark = document.documentElement.classList.toggle('dark');
            localStorage.setItem('drvv3_theme', dark ? 'dark' : 'light');
        });
        $('btn-clear-cache').addEventListener('click', async () => {
            if (!confirm('Hapus seluruh cache terenkripsi di browser?')) return;
            await window.DrvCache.clearAll();
            toast('Seluruh cache lokal dibersihkan.');
            refreshFiles();
        });
        $('btn-refresh').addEventListener('click', () => { refreshFiles(); refreshQuota(); });
        $('search-input').addEventListener('input', renderList);

        document.querySelectorAll('.tab-btn').forEach((b) => {
            b.addEventListener('click', () => { activeTab = b.dataset.tab; updateCounts(); renderList(); });
        });
        document.querySelectorAll('.filter-btn').forEach((b) => {
            b.addEventListener('click', () => setFilter(b.dataset.filter));
        });

        // Upload dropzone
        const dz = $('drop-zone');
        const fi = $('file-input');
        dz.addEventListener('click', () => fi.click());
        fi.addEventListener('change', (e) => { if (e.target.files.length) openUploadModal(e.target.files); e.target.value = ''; });
        ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('border-emerald-500'); }));
        ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('border-emerald-500'); }));
        dz.addEventListener('drop', (e) => { if (e.dataTransfer?.files?.length) openUploadModal(e.dataTransfer.files); });

        // Modals
        $('pw-form').addEventListener('submit', handlePwSubmit);
        $('pw-cancel').addEventListener('click', () => closePwModal());
        $('del-cancel').addEventListener('click', () => $('del-modal').classList.add('hidden'));
        $('del-confirm').addEventListener('click', confirmDelete);
        $('btn-close-gallery').addEventListener('click', closeGallery);
        $('lb-close').addEventListener('click', closeLightbox);
        $('lb-prev').addEventListener('click', () => { lbIndex = (lbIndex - 1 + filteredMedia.length) % filteredMedia.length; updateGalleryLightbox(); });
        $('lb-next').addEventListener('click', () => { lbIndex = (lbIndex + 1) % filteredMedia.length; updateGalleryLightbox(); });

        // Activity tracking for auto-lock
        ['mousemove', 'keydown', 'click', 'touchstart'].forEach((ev) => {
            document.addEventListener(ev, () => { lastActivity = Date.now(); }, { passive: true });
        });

        document.addEventListener('keydown', (e) => {
            if (!$('lb-modal').classList.contains('hidden')) {
                if (e.key === 'Escape') closeLightbox();
                if (filteredMedia.length > 0 && e.key === 'ArrowLeft') $('lb-prev').click();
                if (filteredMedia.length > 0 && e.key === 'ArrowRight') $('lb-next').click();
            } else if (e.key === 'Escape') {
                closePwModal();
                $('del-modal').classList.add('hidden');
            }
        });

        // Load Google Identity Services SDK
        const script = document.createElement('script');
        script.src = 'https://accounts.google.com/gsi/client';
        script.async = true;
        script.defer = true;
        script.onload = initGoogleOAuth;
        document.head.appendChild(script);

        if (window.DrvDrive.loadSessionToken()) {
            onAuthenticated();
        }
    });
})();
