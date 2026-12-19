(() => {
    const $ = id => document.getElementById(id);
    const limit = 256 * 1024 * 1024;
    const decoder = new TextDecoder();
    const crcTable = Uint32Array.from({length: 256}, (_, n) => {
        for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
        return n >>> 0;
    });
    let session;
    let database;
    let prepared = null;
    function crc(bytes) {
        let n = 0xffffffff;
        for (const byte of bytes) n = crcTable[(n ^ byte) & 255] ^ (n >>> 8);
        return (n ^ 0xffffffff) >>> 0;
    }
    function zipIndex(bytes) {
        if (bytes.length < 22) throw new Error('Invalid ZIP archive.');
        const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const u16 = i => v.getUint16(i, true);
        const u32 = i => v.getUint32(i, true);
        let end = bytes.length - 22;
        const bottom = Math.max(0, end - 65535);
        while (end >= bottom && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
        if (end < bottom || u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) throw new Error('Invalid or unsupported ZIP archive.');
        const count = u16(end + 10), start = u32(end + 16), size = u32(end + 12);
        if (count === 65535 || start + size > end || count > 20000) throw new Error('Unsupported ZIP archive.');
        const entries = [];
        let pos = start;
        for (let i = 0; i < count; i++) {
            if (pos + 46 > start + size || u32(pos) !== 0x02014b50) throw new Error('Damaged ZIP directory.');
            const length = u16(pos + 28), extra = u16(pos + 30), comment = u16(pos + 32);
            if (pos + 46 + length + extra + comment > start + size) throw new Error('Damaged ZIP entry.');
            const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + length));
            entries.push({name, flags: u16(pos + 8), method: u16(pos + 10), crc: u32(pos + 16), packed: u32(pos + 20), size: u32(pos + 24), offset: u32(pos + 42)});
            pos += 46 + length + extra + comment;
        }
        return entries;
    }
    function extract(bytes, entry) {
        const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const p = entry.offset;
        if (entry.flags & 1 || entry.size > limit || p + 30 > bytes.length || v.getUint32(p, true) !== 0x04034b50) throw new Error('Unsupported ZIP entry.');
        const start = p + 30 + v.getUint16(p + 26, true) + v.getUint16(p + 28, true);
        if (start + entry.packed > bytes.length) throw new Error('Truncated ZIP entry.');
        const input = bytes.subarray(start, start + entry.packed);
        let output;
        if (entry.method === 0) output = input.slice();
        else if (entry.method === 8) {
            const inflater = new pako.Inflate({raw: true, chunkSize: 65536});
            const chunks = [];
            let count = 0;
            inflater.onData = chunk => {
                count += chunk.length;
                if (count > entry.size || count > limit) throw new Error('ZIP entry exceeds declared size.');
                chunks.push(chunk);
            };
            if (!inflater.push(input, true) || inflater.err || !inflater.ended) throw new Error('Damaged compressed data.');
            output = new Uint8Array(count);
            let offset = 0;
            for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
        } else throw new Error('Unsupported ZIP compression.');
        if (output.length !== entry.size || crc(output) !== entry.crc) throw new Error('ZIP integrity check failed.');
        return output;
    }
    function inspectMod(bytes) {
        const entries = zipIndex(bytes);
        const files = entries.filter(entry => !entry.name.endsWith('/'));
        const paths = new Set();
        let size = 0;
        for (const entry of files) {
            const name = entry.name;
            if (!name || name.includes('\\') || name.startsWith('/') || /^[a-z]:/i.test(name) || name.split('/').some(part => !part || part === '.' || part === '..') || /[\x00-\x1f]/.test(name)) throw new Error('Unsafe path in mod ZIP.');
            const key = name.toLowerCase();
            if (paths.has(key)) throw new Error('Duplicate file path in mod ZIP.');
            paths.add(key);
            size += entry.size;
            if (size > limit || entry.flags & 1 || ![0, 8].includes(entry.method)) throw new Error('Unsupported or oversized mod ZIP.');
        }
        const manifests = files.filter(entry => /(^|\/)mod\.ini$/i.test(entry.name) && !entry.name.startsWith('__MACOSX/'));
        if (manifests.length !== 1) throw new Error(manifests.length ? 'Upload one mod per ZIP.' : 'Not an RSDK mod: mod.ini is missing.');
        const manifest = manifests[0];
        if (!manifest.size || manifest.size > 65536) throw new Error('Invalid mod.ini.');
        const ini = decoder.decode(extract(bytes, manifest)).replace(/^\uFEFF/, '');
        const field = key => (ini.match(new RegExp('^\\s*' + key + '\\s*=(.*)$', 'im')) || [])[1]?.trim() || '';
        return {root: manifest.name.slice(0, -7), name: field('Name'), version: field('Version')};
    }
    function* unpack(bytes, maxSize = limit) {
        let size = 0;
        for (const entry of zipIndex(bytes)) {
            if (entry.name.endsWith('/')) continue;
            if (!entry.name || entry.name.includes('\\') || entry.name.startsWith('/') || /^[a-z]:/i.test(entry.name) || entry.name.split('/').some(part => !part || part === '.' || part === '..') || /[\x00-\x1f]/.test(entry.name)) throw new Error('Unsafe archive path.');
            size += entry.size;
            if (size > maxSize) throw new Error('Archive extraction exceeds the size limit.');
            yield {name: entry.name, bytes: extract(bytes, entry)};
        }
    }
    async function validateMod(file) {
        if (!/\.zip$/i.test(file.name)) throw new Error('Choose a mod ZIP file.');
        if (file.size > limit) throw new Error('Mod ZIP exceeds 256 MB.');
        return inspectMod(new Uint8Array(await file.arrayBuffer()));
    }
    function original(bytes) {
        const isRSDK = data => data.length >= 8 && decoder.decode(data.subarray(0, 4)) === 'RSDK';
        if (isRSDK(bytes)) return bytes;
        const entries = zipIndex(bytes);
        const priorities = ['assets/data.rsdk.xmf', 'assets/data.rsdk', 'data.rsdk.xmf', 'data.rsdk'];
        const entry = priorities.map(name => entries.find(e => e.name.toLowerCase() === name)).find(Boolean);
        if (!entry) throw new Error('Data.rsdk was not found in this APK.');
        const data = extract(bytes, entry);
        if (!isRSDK(data)) throw new Error('The extracted file is not an RSDK archive.');
        return data;
    }
    function openDB() {
        if (!database) database = new Promise((resolve, reject) => {
            if (!window.indexedDB) { reject(new Error('Storage unavailable')); return; }
            const req = indexedDB.open('TeamForeverCrawl', 1);
            let expired = false;
            const timer = setTimeout(() => {
                expired = true;
                reject(new Error('Storage is taking too long.'));
            }, 2500);
            const fail = error => {
                clearTimeout(timer);
                expired = true;
                reject(error);
            };
            req.onupgradeneeded = () => req.result.createObjectStore('files');
            req.onsuccess = () => {
                clearTimeout(timer);
                if (expired) { req.result.close(); return; }
                const db = req.result;
                db.onversionchange = () => { db.close(); database = null; };
                resolve(db);
            };
            req.onerror = () => fail(req.error || new Error('Storage unavailable'));
            req.onblocked = () => fail(new Error('Storage blocked'));
        }).catch(error => { database = null; throw error; });
        return database;
    }
    async function cache(key, value) {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const write = value !== undefined;
            const tx = db.transaction('files', write ? 'readwrite' : 'readonly');
            const store = tx.objectStore('files');
            const req = write ? store.put(value, key) : store.get(key);
            const timer = setTimeout(() => {
                try { tx.abort(); } catch {}
                reject(new Error('Storage operation timed out.'));
            }, write ? 30000 : 4000);
            tx.oncomplete = () => { clearTimeout(timer); resolve(req.result); };
            tx.onerror = tx.onabort = () => { clearTimeout(timer); reject(tx.error || new Error('Storage failed')); };
        });
    }
    function ensure(s) {
        if (session !== s || s.controller.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    }
    function progress(s, title, loaded = 0, total = 0, detail = '') {
        ensure(s);
        $('crawl-stage').textContent = detail ? title : '';
        const known = total > 0;
        const pct = known ? Math.min(100, Math.floor(loaded / total * 100)) : 0;
        $('crawl-track').classList.toggle('unknown', !known);
        $('crawl-fill').style.width = known ? `${pct}%` : '';
        if (known) $('crawl-track').setAttribute('aria-valuenow', pct);
        else $('crawl-track').removeAttribute('aria-valuenow');
        $('crawl-count').textContent = known ? `${pct}%` : loaded ? `${(loaded / 1048576).toFixed(1)} MB` : '';
        $('crawl-detail').textContent = detail;
    }
    const imported = new Map();
    const persisted = new Set();
    const sourceKey = id => `${id}:user-files:v1`;
    function checkGame(id) {
        if (!['s1f', 's2a'].includes(id)) throw new Error('Unknown game.');
    }
    function safePath(name) {
        return name && !name.includes('\\') && !name.startsWith('/') && !/[:\x00-\x1f]/.test(name) && !name.split('/').some(part => !part || part === '.' || part === '..');
    }
    function payloadEntries(bytes, id) {
        const entries = zipIndex(bytes);
        const marker = 'data/game/gameconfig.bin';
        const roots = entries.filter(entry => entry.name.toLowerCase().endsWith(marker)).map(entry => entry.name.slice(0, -marker.length)).filter(root => !root || root.endsWith('/'));
        const matches = roots.filter(root => entries.some(entry => entry.name.toLowerCase() === (root + 'Scripts/Players/PlayerObject.txt').toLowerCase()));
        if (matches.length !== 1) throw new Error('Select one Team Forever game ZIP containing Data and Scripts.');
        const root = matches[0];
        const manifest = entries.find(entry => entry.name.toLowerCase() === (root + 'mod.ini').toLowerCase());
        if (manifest && manifest.size <= 65536) {
            const name = decoder.decode(extract(bytes, manifest));
            if ((id === 's1f' && /^Name\s*=.*Sonic 2 Absolute/im.test(name)) || (id === 's2a' && /^Name\s*=.*Sonic 1 Forever/im.test(name))) throw new Error('This archive belongs to the other game.');
        }
        if ((id === 's1f' && /sonic.?2.?absolute/i.test(root)) || (id === 's2a' && /sonic.?1.?forever/i.test(root))) throw new Error('This archive belongs to the other game.');
        const paths = new Set(), result = [];
        let total = 0;
        for (const entry of entries) {
            if (!entry.name.toLowerCase().startsWith(root.toLowerCase()) || entry.name.endsWith('/')) continue;
            let name = entry.name.slice(root.length);
            if (!/^(data|scripts)\//i.test(name)) continue;
            if (!safePath(entry.name)) throw new Error('Unsafe path in game ZIP.');
            name = name.replace(/^data\//i, 'Data/').replace(/^scripts\//i, 'Scripts/');
            const key = name.toLowerCase();
            if (key === marker) name = 'Data/Game/GameConfig.bin';
            if (key === 'scripts/players/playerobject.txt') name = 'Scripts/Players/PlayerObject.txt';
            if (paths.has(key)) throw new Error('Duplicate game file in ZIP.');
            paths.add(key);
            total += entry.size;
            if (total > limit || entry.flags & 1 || ![0, 8].includes(entry.method)) throw new Error('Unsupported or oversized game ZIP.');
            result.push({entry, name});
        }
        return result;
    }
    function* unpackPayload(bytes, id) {
        for (const {entry, name} of payloadEntries(bytes, id)) yield {name, bytes: extract(bytes, entry)};
    }
    async function getSources(id) {
        checkGame(id);
        if (imported.has(id)) return imported.get(id);
        const stored = await cache(sourceKey(id)).catch(() => null);
        const value = stored && stored.version === window.launcherConfig.games[id].version ? stored : {};
        if (value === stored) persisted.add(id);
        if (!imported.has(id)) imported.set(id, value);
        return imported.get(id);
    }
    async function ready(id) {
        const files = await getSources(id);
        return {data: Boolean(files.data?.length), payload: Boolean(files.payload?.length)};
    }
    async function resetSource(id) {
        checkGame(id);
        await cache(sourceKey(id), null);
        imported.delete(id);
    }
    function installerUnavailable(detail) {
        console.error('Installer:', detail);
        const archived = /(^|\.)web\.archive\.org$/i.test(location.hostname);
        return new Error(archived ? 'Please use the live website to install and play.' : 'Installer support is currently unavailable. Please try again later.');
    }
    async function unpackInstaller(id, file, onProgress) {
        const url = new URL('installer-worker.js?v=2.0.3', document.baseURI);
        onProgress?.('Checking installer extractor...');
        let response;
        try { response = await fetch(url, {cache:'no-store'}); }
        catch (error) { throw installerUnavailable(error); }
        if (!response.ok) throw installerUnavailable(`Installer worker: HTTP ${response.status}`);
        if (!/javascript|ecmascript/i.test(response.headers.get('content-type') || '')) throw installerUnavailable('Installer worker has an invalid content type.');
        return new Promise((resolve, reject) => {
            let worker;
            try { worker = new Worker(url, {type:'module'}); }
            catch (error) { reject(installerUnavailable(error)); return; }
            let done = false;
            const timer = setTimeout(() => finish(new Error('Installer extraction timed out. Try again on a desktop browser.')), 180000);
            function finish(error, bytes) {
                if (done) return;
                done = true;
                clearTimeout(timer);
                worker.terminate();
                if (error) reject(error);
                else resolve(new Uint8Array(bytes));
            }
            worker.onmessage = ({data}) => {
                if (data.type === 'progress') onProgress?.(data.text);
                else if (data.type === 'error') finish(data.unavailable ? installerUnavailable('Installer initialization failed in worker.') : new Error(data.text || 'Could not read the installer.'));
                else if (data.type === 'done') finish(null, data.bytes);
            };
            worker.onerror = event => finish(installerUnavailable(event.message || 'Installer worker failed.'));
            worker.onmessageerror = () => finish(new Error('Installer data could not be read.'));
            try { worker.postMessage({id, file}); } catch (error) { finish(installerUnavailable(error)); }
        });
    }
    async function loadDefaultPayload(id, onProgress) {
        checkGame(id);
        const source = window.launcherConfig.games[id].defaultPayload;
        const state = await ready(id);
        if (!source || !state.data || state.payload) return state;
        const url = new URL(source, document.baseURI);
        if (url.origin !== location.origin || !url.pathname.toLowerCase().endsWith('.zip')) throw new Error('The default game ZIP must be hosted on this website.');
        onProgress?.('Loading Team Forever files...');
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 60000);
        try {
            const response = await fetch(url, {signal: controller.signal, credentials: 'same-origin', redirect: 'error'});
            if (!response.ok) throw new Error('Game files are temporarily unavailable.');
            if (Number(response.headers.get('content-length')) > limit) throw new Error('Default game ZIP exceeds 256 MB.');
            if (!response.body) throw new Error('Default game ZIP could not be read.');
            const reader = response.body.getReader(), chunks = [];
            let size = 0;
            while (true) {
                const {done, value} = await reader.read();
                if (done) break;
                size += value.length;
                if (size > limit) { controller.abort(); throw new Error('Default game ZIP exceeds 256 MB.'); }
                chunks.push(value);
            }
            return await importSource(id, 'default', new File(chunks, id + '.zip'), onProgress);
        } finally { clearTimeout(timer); }
    }
    async function importSource(id, type, file, onProgress) {
        checkGame(id);
        if (!file || !file.size || file.size > limit) throw new Error('Select a non-empty file under 256 MB.');
        const files = {...await getSources(id)};
        if (type === 'apk' || type === 'rsdk') {
            if (type === 'apk' && !/\.apk$/i.test(file.name)) throw new Error('Select an Android APK.');
            if (type === 'rsdk' && !/\.(rsdk|xmf)$/i.test(file.name)) throw new Error('Select Data.RSDK or Data.RSDK.xmf.');
            const bytes = new Uint8Array(await file.arrayBuffer());
            if (type === 'apk' && decoder.decode(bytes.subarray(0, 4)) === 'RSDK') throw new Error('Select an APK or use Data.RSDK Instead.');
            if (type === 'rsdk' && decoder.decode(bytes.subarray(0, 4)) !== 'RSDK') throw new Error('Not an RSDK data file.');
            files.data = original(bytes);
            if (type === 'apk') {
                const entries = zipIndex(bytes);
                if (entries.some(entry => /(^|\/)data\/game\/gameconfig\.bin$/i.test(entry.name)) && entries.some(entry => /(^|\/)scripts\/players\/playerobject\.txt$/i.test(entry.name))) {
                    for (const entry of unpackPayload(bytes, id)) { }
                    files.payload = bytes;
                }
            }
        } else if (type === 'installer' || type === 'pack' || type === 'default') {
            const installer = /\.(exe|msi|apk)$/i.test(file.name);
            if (!/\.zip$/i.test(file.name) && (!installer || !window.launcherConfig.allowInstaller)) throw new Error('Select a Team Forever ZIP or an enabled EXE/MSI/APK installer.');
            const bytes = installer ? await unpackInstaller(id, file, onProgress) : new Uint8Array(await file.arrayBuffer());
            if (!bytes.length || bytes.length > limit) throw new Error('Extracted game archive exceeds the size limit.');
            onProgress?.('Checking extracted game files...');
            for (const entry of unpackPayload(bytes, id)) { }
            files.payload = bytes;
            const entries = zipIndex(bytes);
            const data = entries.filter(entry => /(^|\/)data\.rsdk(\.xmf)?$/i.test(entry.name));
            if (type === 'default' && (data.length || entries.some(entry => /\.apk$/i.test(entry.name)))) throw new Error('The default ZIP must not contain original SEGA game data.');
            if (data.length === 1) files.data = original(extract(bytes, data[0]));
        } else throw new Error('Unknown source type.');
        files.version = window.launcherConfig.games[id].version;
        if (files.payload && crypto.subtle) {
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', files.payload));
            files.hash = Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
        } else if (files.payload) throw new Error('HTTPS or localhost is required for local game setup.');
        imported.set(id, files);
        persisted.delete(id);
        try { await cache(sourceKey(id), files); }
        catch { return {...await ready(id), persistent: false}; }
        persisted.add(id);
        return {...await ready(id), persistent: true};
    }
    async function run(s) {
        s.running = true;
        $('crawl-retry').hidden = true;
        $('crawl-cancel').textContent = 'CANCEL';
        try {
            progress(s, 'CHECKING GAME FILES...');
            let files = await getSources(s.id);
            ensure(s);
            if (!files.data || !files.payload) throw new Error('Game files missing. Go back and complete setup.');
            let data = original(files.data);
            let pack = files.payload;
            payloadEntries(pack, s.id);
            progress(s, 'CHECKING UPLOADED MODS...');
            const localMods = [];
            for (const file of s.mods) {
                if (file.size > limit) throw new Error(`Mod too large: ${file.name}`);
                const bytes = new Uint8Array(await file.arrayBuffer());
                const {root} = inspectMod(bytes);
                localMods.push({name: file.name, bytes, root});
                ensure(s);
            }
            prepared = {id: s.id, version: s.game.version, data, payload: pack, payloadHash: files.hash, mods: localMods};
            files = pack = data = null;
            if (persisted.has(s.id)) imported.delete(s.id);
            progress(s, 'LOADING ENGINE...');
            await window.launchPrepared(prepared, s.controller.signal, title => progress(s, title));
            ensure(s);
            prepared.payload = null;
            prepared.mods = [];
            if (persisted.has(s.id)) imported.delete(s.id);
        } catch (error) {
            if (session !== s || s.controller.signal.aborted) return;
            console.error('Game preparation:', error);
            progress(s, 'UNABLE TO PREPARE GAME', 0, 1, error.message || 'Could not start the game. Please try again.');
            $('crawl-count').textContent = '';
            $('crawl-cancel').textContent = 'CLOSE';
            $('crawl-retry').hidden = false;
        } finally { s.running = false; }
    }
    function open(id, game, mods, onBack) {
        prepared = null;
        session = {id, game, mods, onBack, controller: new AbortController(), running: false};
        run(session);
        $('crawl-cancel').focus({preventScroll: true});
    }
    function close() {
        if (!session) return;
        const s = session;
        session = null;
        s.controller.abort();
        prepared = null;
        s.onBack();
    }
    $('crawl-cancel').addEventListener('click', close);
    $('crawl-retry').addEventListener('click', () => { if (session && !session.running) run(session); });
    window.crawl = {open, close, validateMod, unpack, unpackPayload, ready, importSource, loadDefaultPayload, resetSource, loadMods: id => cache(`${id}:user-mods:v1`), saveMods: (id, items) => cache(`${id}:user-mods:v1`, items), loadEngineState: id => cache(`${id}:engine-saves:v1`), saveEngineState: (id, value) => cache(`${id}:engine-saves:v1`, value), loadPendingSave: id => cache(`${id}:pending-save:v1`), savePendingSave: (id, value) => cache(`${id}:pending-save:v1`, value), loadSaveLocation: id => cache(`${id}:save-location:v1`), saveSaveLocation: (id, value) => cache(`${id}:save-location:v1`, value), getPrepared: () => prepared};
})();
