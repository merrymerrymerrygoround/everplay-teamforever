(() => {
    const names = new Map(['SData.bin', 'SGame.bin', 'UData.bin', 'SaveRAM.bin'].map(name => [name.toLowerCase(), name]));
    const maxFile = 16 * 1024 * 1024;
    const maxBackup = maxFile * names.size + 65536;
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const crcTable = Uint32Array.from({length:256}, (_, n) => {
        for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
        return n >>> 0;
    });
    const canonical = name => typeof name === 'string' ? names.get(name.toLowerCase()) : undefined;
    const game = id => {
        if (!['s1f', 's2a'].includes(id)) throw new Error('Unknown game.');
        return id;
    };
    function normalize(files) {
        if (!Array.isArray(files)) throw new Error('Invalid save list.');
        const result = new Map();
        for (const file of files) {
            const name = canonical(file?.name);
            if (!name || result.has(name)) throw new Error('Invalid or duplicate save filename.');
            if (!(ArrayBuffer.isView(file.bytes) || Object.prototype.toString.call(file.bytes) === '[object ArrayBuffer]')) throw new Error('Invalid save data.');
            const bytes = ArrayBuffer.isView(file.bytes) ? new Uint8Array(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength).slice() : new Uint8Array(file.bytes).slice();
            if (!bytes.length || bytes.length > maxFile) throw new Error(`Invalid size for ${name}.`);
            if (/^S(Data|Game)\.bin$/.test(name) && (bytes.length > 32768 || bytes.length % 4)) throw new Error(`Invalid RSDK save size for ${name}.`);
            result.set(name, {name, bytes});
        }
        return [...result.values()];
    }
    function crc(bytes) {
        let n = 0xffffffff;
        for (const byte of bytes) n = crcTable[(n ^ byte) & 255] ^ (n >>> 8);
        return (n ^ 0xffffffff) >>> 0;
    }
    function archive(id, files) {
        game(id);
        files = normalize(files);
        if (!files.length) throw new Error('No save files found. Play and save the game first.');
        const manifest = {format:'TeamForeverSave', version:1, game:id, files:files.map(file => file.name)};
        const entries = [{name:'manifest.json', bytes:encoder.encode(JSON.stringify(manifest))}, ...files];
        const local = [], central = [];
        let offset = 0, centralSize = 0;
        for (const entry of entries) {
            const name = encoder.encode(entry.name), data = entry.bytes, sum = crc(data);
            const header = new Uint8Array(30 + name.length), h = new DataView(header.buffer);
            h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(12, 33, true);
            h.setUint32(14, sum, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true); header.set(name, 30);
            const dir = new Uint8Array(46 + name.length), d = new DataView(dir.buffer);
            d.setUint32(0, 0x02014b50, true); d.setUint16(4, 20, true); d.setUint16(6, 20, true); d.setUint16(14, 33, true);
            d.setUint32(16, sum, true); d.setUint32(20, data.length, true); d.setUint32(24, data.length, true); d.setUint16(28, name.length, true); d.setUint32(42, offset, true); dir.set(name, 46);
            local.push(header, data); central.push(dir); offset += header.length + data.length; centralSize += dir.length;
        }
        const end = new Uint8Array(22), e = new DataView(end.buffer);
        e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true); e.setUint32(12, centralSize, true); e.setUint32(16, offset, true);
        return new Blob([...local, ...central, end], {type:'application/zip'});
    }
    async function parse(id, file) {
        game(id);
        if (!file || !file.size || file.size > maxBackup) throw new Error('Invalid or oversized save file.');
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (/\.bin$/i.test(file.name)) {
            const name = canonical(file.name);
            if (!name) throw new Error('Select SData.bin, SGame.bin, UData.bin or SaveRAM.bin.');
            return {raw:true, files:normalize([{name, bytes}])};
        }
        if (!/\.zip$/i.test(file.name)) throw new Error('Select a save backup ZIP or native BIN file.');
        let manifest;
        const files = [];
        for (const entry of window.crawl.unpack(bytes, maxBackup)) {
            if (entry.name === 'manifest.json') {
                if (manifest || entry.bytes.length > 4096) throw new Error('Invalid backup manifest.');
                manifest = JSON.parse(decoder.decode(entry.bytes));
            } else files.push(entry);
        }
        if (!manifest || manifest.format !== 'TeamForeverSave' || manifest.version !== 1) throw new Error('Not a Team Forever save backup.');
        if (manifest.game !== id) throw new Error('This backup belongs to the other game.');
        const clean = normalize(files);
        if (!clean.length || !Array.isArray(manifest.files) || manifest.files.length !== clean.length || new Set(manifest.files).size !== clean.length || clean.some(file => !manifest.files.includes(file.name))) throw new Error('Incomplete save backup.');
        return {raw:false, files:clean};
    }
    function merge(previous, incoming) {
        if (!incoming.raw) return normalize(incoming.files);
        const files = new Map(normalize(previous).map(file => [file.name, file]));
        for (const file of normalize(incoming.files)) {
            if (file.name === 'SData.bin') files.delete('SGame.bin');
            if (file.name === 'SGame.bin') files.delete('SData.bin');
            files.set(file.name, file);
        }
        return [...files.values()];
    }
    function readIDBFS(id) {
        game(id);
        return new Promise((resolve, reject) => {
            const request = indexedDB.open('/tf');
            let missing = false;
            request.onupgradeneeded = () => { missing = true; request.transaction.abort(); };
            request.onerror = () => missing ? resolve(null) : reject(request.error || new Error('Save storage could not be opened.'));
            request.onblocked = () => reject(new Error('Save storage is busy. Close other game tabs.'));
            request.onsuccess = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains('FILE_DATA')) { db.close(); resolve(null); return; }
                const files = [], prefix = `/tf/${id}/`;
                const tx = db.transaction('FILE_DATA', 'readonly');
                const store = tx.objectStore('FILE_DATA');
                const cursor = store.openKeyCursor(IDBKeyRange.bound(prefix, prefix + '\uffff'));
                cursor.onsuccess = () => {
                    const item = cursor.result;
                    if (!item) return;
                    const name = canonical(String(item.key).slice(prefix.length));
                    if (name) {
                        const get = store.get(item.key);
                        get.onsuccess = () => { if (get.result?.contents && !files.some(file => file.name === name)) files.push({name, bytes:get.result.contents}); };
                    }
                    item.continue();
                };
                tx.oncomplete = () => { db.close(); try { resolve(normalize(files)); } catch (error) { reject(error); } };
                tx.onabort = tx.onerror = () => { db.close(); reject(tx.error || new Error('Save storage read failed.')); };
            };
        });
    }
    async function read(id) {
        game(id);
        const pending = await window.crawl.loadPendingSave(id);
        if (pending) return normalize(pending.files);
        const location = await window.crawl.loadSaveLocation(id);
        const fallback = async () => normalize((await window.crawl.loadEngineState(id) || []).filter(file => canonical(file.name)));
        if (location === 'fallback') return fallback();
        const stored = await readIDBFS(id);
        if (stored !== null && (stored.length || location === 'persistent')) return stored;
        return fallback();
    }
    async function stage(id, files) {
        game(id);
        const token = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
        await window.crawl.savePendingSave(id, {token, files:normalize(files)});
    }
    function download(id, blob) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${id.toUpperCase()}-save-${new Date().toISOString().slice(0,10)}.zip`;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    window.TFSaves = {canonical, normalize, archive, parse, merge, read, stage, download};
})();
