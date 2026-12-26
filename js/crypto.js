// js/crypto.js — Hardened Zero-Knowledge Encryption (DRVV3)
// Format: [5B "DRVV3"][1B version=1][4B uint32be iter][16B salt][12B iv][ciphertext + 16B GCM tag]
// AAD binds the entire header (magic + version + iter + salt) to prevent tampering.
window.DrvCrypto = (() => {
    const MAGIC = new TextEncoder().encode('DRVV3'); // 5 bytes
    const VERSION = 1;
    const HEADER_LEN = 5 + 1 + 4 + 16 + 12; // 38 bytes

    function randomBytes(len) {
        return window.crypto.getRandomValues(new Uint8Array(len));
    }

    function randomName(len = 16) {
        const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
        const vals = window.crypto.getRandomValues(new Uint32Array(len));
        let out = '';
        for (let i = 0; i < len; i++) out += chars[vals[i] % chars.length];
        return out;
    }

    async function deriveKey(password, salt, iterations, usage) {
        const baseKey = await window.crypto.subtle.importKey(
            'raw',
            new TextEncoder().encode(password),
            { name: 'PBKDF2' },
            false,
            ['deriveKey']
        );
        return window.crypto.subtle.deriveKey(
            { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
            baseKey,
            { name: 'AES-GCM', length: 256 },
            false,
            usage
        );
    }

    function buildHeader(version, iterations, salt, iv) {
        const header = new Uint8Array(HEADER_LEN);
        const view = new DataView(header.buffer);
        header.set(MAGIC, 0);
        view.setUint8(5, version);
        view.setUint32(6, iterations, false); // big-endian
        header.set(salt, 10);
        header.set(iv, 26);
        return header;
    }

    function checkMagic(bytes) {
        if (!bytes || bytes.byteLength < HEADER_LEN + 16) return false;
        for (let i = 0; i < MAGIC.length; i++) {
            if (bytes[i] !== MAGIC[i]) return false;
        }
        return true;
    }

    async function encryptBytes(plainBytes, password, iterations = window.DRV_CONFIG.PBKDF2_ITERATIONS) {
        const salt = randomBytes(16);
        const iv = randomBytes(12);
        const header = buildHeader(VERSION, iterations, salt, iv);
        const aad = header.subarray(0, 26); // magic + version + iter + salt
        const key = await deriveKey(password, salt, iterations, ['encrypt']);

        const cipherBuf = await window.crypto.subtle.encrypt(
            { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
            key,
            plainBytes
        );

        const packed = new Uint8Array(HEADER_LEN + cipherBuf.byteLength);
        packed.set(header, 0);
        packed.set(new Uint8Array(cipherBuf), HEADER_LEN);
        return packed;
    }

    async function decryptBytes(packedBytes, password) {
        if (checkMagic(packedBytes)) {
            const view = new DataView(packedBytes.buffer, packedBytes.byteOffset, packedBytes.byteLength);
            const version = view.getUint8(5);
            if (version !== VERSION) throw new Error('Versi format enkripsi tidak didukung.');
            const iterations = view.getUint32(6, false);
            if (iterations < 50000 || iterations > 5000000) throw new Error('Parameter iterasi tidak valid.');

            const salt = packedBytes.subarray(10, 26);
            const iv = packedBytes.subarray(26, 38);
            const aad = packedBytes.subarray(0, 26);
            const ciphertext = packedBytes.subarray(HEADER_LEN);
            const key = await deriveKey(password, salt, iterations, ['decrypt']);

            return await window.crypto.subtle.decrypt(
                { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
                key,
                ciphertext
            );
        }

        // Backwards compatibility: legacy GULER format [16B salt][12B iv][ciphertext] (100k iter)
        if (packedBytes && packedBytes.byteLength >= 44) {
            const salt = packedBytes.subarray(0, 16);
            const iv = packedBytes.subarray(16, 28);
            const ciphertext = packedBytes.subarray(28);
            const key = await deriveKey(password, salt, 100000, ['decrypt']);
            return await window.crypto.subtle.decrypt(
                { name: 'AES-GCM', iv, tagLength: 128 },
                key,
                ciphertext
            );
        }

        throw new Error('Format file terenkripsi tidak valid.');
    }

    function bytesToBase64(bytes) {
        let bin = '';
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        return btoa(bin);
    }

    function base64ToBytes(b64) {
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }

    async function encryptText(text, password) {
        const bytes = new TextEncoder().encode(text);
        const packed = await encryptBytes(bytes, password);
        return 'v3:' + bytesToBase64(packed);
    }

    async function decryptText(encoded, password) {
        if (!encoded || !encoded.startsWith('v3:')) return '';
        const packed = base64ToBytes(encoded.slice(3));
        const buf = await decryptBytes(packed, password);
        return new TextDecoder().decode(buf);
    }

    return {
        randomName,
        encryptBytes,
        decryptBytes,
        encryptText,
        decryptText,
    };
})();
