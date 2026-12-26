// js/drive.js — Hardened Google Drive API v3 wrapper (Resumable Upload + Quota + Session-only Token)
window.DrvDrive = (() => {
    const SESSION_TOKEN_KEY = 'drvv3_access_token';
    const SESSION_EXP_KEY = 'drvv3_token_exp';
    let accessToken = null;
    let tokenExpiresAt = 0;
    let onAuthExpired = null;

    class AuthError extends Error {
        constructor(message = 'Sesi Google Drive berakhir. Silakan login kembali.') {
            super(message);
            this.name = 'AuthError';
        }
    }

    function setToken(token, expiresInSeconds = 3500) {
        accessToken = token;
        tokenExpiresAt = Date.now() + expiresInSeconds * 1000;
        try {
            sessionStorage.setItem(SESSION_TOKEN_KEY, token);
            sessionStorage.setItem(SESSION_EXP_KEY, String(tokenExpiresAt));
        } catch { /* ignore storage restrictions */ }
    }

    function loadSessionToken() {
        try {
            const t = sessionStorage.getItem(SESSION_TOKEN_KEY);
            const exp = Number(sessionStorage.getItem(SESSION_EXP_KEY) || 0);
            if (t && exp > Date.now() + 10000) {
                accessToken = t;
                tokenExpiresAt = exp;
                return t;
            }
        } catch { /* ignore */ }
        return null;
    }

    function clearToken() {
        accessToken = null;
        tokenExpiresAt = 0;
        try {
            sessionStorage.removeItem(SESSION_TOKEN_KEY);
            sessionStorage.removeItem(SESSION_EXP_KEY);
        } catch { /* ignore */ }
    }

    function getRemainingSeconds() {
        return Math.max(0, Math.floor((tokenExpiresAt - Date.now()) / 1000));
    }

    function setAuthExpiredHandler(fn) {
        onAuthExpired = fn;
    }

    async function apiFetch(url, options = {}) {
        if (!accessToken) {
            if (onAuthExpired) onAuthExpired();
            throw new AuthError();
        }
        const headers = new Headers(options.headers || {});
        headers.set('Authorization', `Bearer ${accessToken}`);
        const res = await fetch(url, { ...options, headers });
        if (res.status === 401) {
            clearToken();
            if (onAuthExpired) onAuthExpired('Token Google Drive kedaluwarsa. Silakan masuk kembali.');
            throw new AuthError();
        }
        return res;
    }

    async function getOrCreateFolder(name) {
        const q = encodeURIComponent(`name = '${name.replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
        const res = await apiFetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`);
        if (!res.ok) throw new Error('Gagal mencari folder Drive.');
        const data = await res.json();
        if (data.files && data.files.length > 0) return data.files[0].id;

        const create = await apiFetch('https://www.googleapis.com/drive/v3/files', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder' }),
        });
        if (!create.ok) throw new Error('Gagal membuat folder Drive.');
        const folder = await create.json();
        return folder.id;
    }

    async function listFiles(folderId) {
        const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
        let all = [];
        let pageToken = null;
        do {
            const pt = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
            const res = await apiFetch(
                `https://www.googleapis.com/drive/v3/files?q=${q}&pageSize=100&fields=nextPageToken,files(id,name,description,modifiedTime,size,appProperties)&orderBy=modifiedTime desc${pt}`
            );
            if (!res.ok) throw new Error('Gagal memuat daftar file dari Drive.');
            const data = await res.json();
            if (data.files) all = all.concat(data.files);
            pageToken = data.nextPageToken || null;
        } while (pageToken);
        return all;
    }

    async function getStorageQuota() {
        const res = await apiFetch('https://www.googleapis.com/drive/v3/about?fields=storageQuota,user(emailAddress,displayName)');
        if (!res.ok) return null;
        return await res.json();
    }

    async function uploadMultipart(folderId, encryptedBytes, metadata) {
        const boundary = 'drvv3_' + window.DrvCrypto.randomName(12);
        const enc = new TextEncoder();
        const header = enc.encode(
            `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ ...metadata, parents: [folderId] })}\r\n` +
            `--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`
        );
        const footer = enc.encode(`\r\n--${boundary}--`);
        const body = new Blob([header, encryptedBytes, footer], { type: `multipart/related; boundary=${boundary}` });

        const res = await apiFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
            method: 'POST',
            headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
            body,
        });
        if (!res.ok) throw new Error('Gagal mengunggah file (multipart).');
        return await res.json();
    }

    function uploadResumable(folderId, encryptedBytes, metadata, onProgress) {
        return new Promise(async (resolve, reject) => {
            try {
                const initRes = await apiFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json; charset=UTF-8',
                        'X-Upload-Content-Type': 'application/octet-stream',
                        'X-Upload-Content-Length': String(encryptedBytes.byteLength),
                    },
                    body: JSON.stringify({ ...metadata, parents: [folderId] }),
                });
                if (!initRes.ok) return reject(new Error('Gagal memulai resumable upload.'));
                const uploadUrl = initRes.headers.get('Location');
                if (!uploadUrl) return reject(new Error('URL upload resumable tidak diterima.'));

                const xhr = new XMLHttpRequest();
                xhr.open('PUT', uploadUrl);
                xhr.setRequestHeader('Content-Type', 'application/octet-stream');
                xhr.upload.onprogress = (e) => {
                    if (e.lengthComputable && onProgress) {
                        onProgress(Math.round((e.loaded / e.total) * 100));
                    }
                };
                xhr.onload = () => {
                    if (xhr.status >= 200 && xhr.status < 300) {
                        try { resolve(JSON.parse(xhr.responseText)); }
                        catch { resolve({}); }
                    } else {
                        reject(new Error(`Upload gagal (HTTP ${xhr.status}).`));
                    }
                };
                xhr.onerror = () => reject(new Error('Koneksi terputus saat mengunggah.'));
                xhr.send(encryptedBytes);
            } catch (err) {
                reject(err);
            }
        });
    }

    async function uploadEncrypted(folderId, encryptedBytes, metadata, onProgress) {
        if (encryptedBytes.byteLength >= window.DRV_CONFIG.RESUMABLE_THRESHOLD_BYTES) {
            return uploadResumable(folderId, encryptedBytes, metadata, onProgress);
        }
        if (onProgress) onProgress(50);
        const result = await uploadMultipart(folderId, encryptedBytes, metadata);
        if (onProgress) onProgress(100);
        return result;
    }

    async function downloadFile(fileId, onProgress) {
        const res = await apiFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`);
        if (!res.ok) throw new Error('Gagal mengunduh file dari Drive.');
        const total = Number(res.headers.get('Content-Length') || 0);
        if (!res.body || !total) {
            const buf = new Uint8Array(await res.arrayBuffer());
            if (onProgress) onProgress(100);
            return buf;
        }
        const reader = res.body.getReader();
        const chunks = [];
        let received = 0;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            received += value.byteLength;
            if (onProgress) onProgress(Math.round((received / total) * 100));
        }
        const out = new Uint8Array(received);
        let offset = 0;
        for (const c of chunks) {
            out.set(c, offset);
            offset += c.byteLength;
        }
        return out;
    }

    async function deleteFile(fileId, permanent = false) {
        if (permanent) {
            const res = await apiFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
                method: 'DELETE',
            });
            if (!res.ok) throw new Error('Gagal menghapus permanen di Drive.');
            return;
        }
        const res = await apiFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ trashed: true }),
        });
        if (!res.ok) throw new Error('Gagal memindahkan ke Sampah Drive.');
    }

    return {
        AuthError,
        setToken,
        loadSessionToken,
        clearToken,
        getRemainingSeconds,
        setAuthExpiredHandler,
        getOrCreateFolder,
        listFiles,
        getStorageQuota,
        uploadEncrypted,
        downloadFile,
        deleteFile,
    };
})();
