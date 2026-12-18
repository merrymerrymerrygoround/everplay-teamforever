(() => {
    const canvas = document.querySelector('#canvas');
    const workers = new Set();
    const NativeWorker = window.Worker;
    window.Worker = function(...args) {
        const worker = new NativeWorker(...args);
        workers.add(worker);
        return worker;
    };
    window.Worker.prototype = NativeWorker.prototype;
    window.tfRelease = () => {
        for (const worker of workers) { try { worker.terminate(); } catch {} }
        workers.clear();
        for (const type of ['webgl2', 'webgl']) {
            try { canvas.getContext(type)?.getExtension('WEBGL_lose_context')?.loseContext(); } catch {}
        }
        try { canvas.width = 1; canvas.height = 1; } catch {}
    };
    window.addEventListener('pagehide', () => window.tfRelease());
    window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
    const mobile = matchMedia('(pointer:coarse)').matches || (navigator.maxTouchPoints > 0 && (matchMedia('(hover:none)').matches || /Android|iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.userAgentData?.mobile === true));
    canvas.addEventListener('contextmenu', event => event.preventDefault());
    function fitCanvas() {
        if (canvas.width > 0 && canvas.height > 0) canvas.style.setProperty('--game-aspect', String(canvas.width / canvas.height));
    }
    new MutationObserver(fitCanvas).observe(canvas, {attributes:true, attributeFilter:['width','height']});
    fitCanvas();
    const store = '/tfs';
    const work = '/tfrun';
    let fs, root, gameId, persistent = false, started = false, syncing = null, timer, healthTimer;
    const saveNames = /^(sdata\.bin|sgame\.bin|udata\.bin|saveram\.bin|settings\.ini)$/i;
    const send = (type, detail = '') => parent.postMessage({source: 'tf-engine', type, detail}, location.origin);
    const report = error => {
        console.error('Game engine:', error);
        const reason = String(error?.message || error || '').replace(/\s+/g, ' ').trim().slice(0, 160);
        send('error', 'The game could not start or stopped unexpectedly. Please try again.' + (reason ? ` (${reason})` : ''));
    };
    const exists = path => fs.analyzePath(path).exists;
    function mkdir(path) {
        let current = '';
        for (const part of path.split('/').filter(Boolean)) {
            current += '/' + part;
            if (!exists(current)) fs.mkdir(current);
        }
    }
    function write(path, bytes, own = false) {
        mkdir(path.slice(0, path.lastIndexOf('/')));
        fs.writeFile(path, bytes, own ? {canOwn: true} : {});
    }
    function remove(path) {
        if (!exists(path)) return;
        for (const name of fs.readdir(path)) {
            if (name === '.' || name === '..') continue;
            const item = `${path}/${name}`;
            if (fs.isDir(fs.stat(item).mode)) remove(item);
            else fs.unlink(item);
        }
        fs.rmdir(path);
    }
    const sync = populate => new Promise((resolve, reject) => fs.syncfs(populate, e => e ? reject(e) : resolve()));
    function persistSaves() {
        const dir = `${store}/${gameId}`;
        mkdir(dir);
        for (const name of fs.readdir(root)) {
            if (!saveNames.test(name)) continue;
            const item = `${root}/${name}`;
            const stat = fs.stat(item);
            if (!fs.isDir(stat.mode) && stat.size <= 16 * 1024 * 1024) fs.writeFile(`${dir}/${name}`, fs.readFile(item));
        }
    }
    function restorePersisted() {
        const dir = `${store}/${gameId}`;
        if (!exists(dir)) return;
        for (const name of fs.readdir(dir)) {
            const item = `${dir}/${name}`;
            if (saveNames.test(name) && !fs.isDir(fs.stat(item).mode)) write(`${root}/${name}`, fs.readFile(item));
        }
    }
    async function migrateLegacy() {
        if (!window.indexedDB) return;
        const db = await new Promise(resolve => {
            const request = indexedDB.open('/tf');
            request.onupgradeneeded = () => request.transaction.abort();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => resolve(null);
            request.onblocked = () => resolve(null);
        });
        if (!db) return;
        try {
            if (!db.objectStoreNames.contains('FILE_DATA')) return;
            const pattern = /^\/tf\/(s1f|s2a)\/(sdata\.bin|sgame\.bin|udata\.bin|saveram\.bin|settings\.ini)$/i;
            const keys = await new Promise((resolve, reject) => {
                const found = [];
                const request = db.transaction('FILE_DATA', 'readonly').objectStore('FILE_DATA').openKeyCursor();
                request.onsuccess = () => {
                    const cursor = request.result;
                    if (!cursor) { resolve(found); return; }
                    if (pattern.test(String(cursor.key))) found.push(String(cursor.key));
                    cursor.continue();
                };
                request.onerror = () => reject(request.error);
            });
            for (const key of keys) {
                const [, id, name] = pattern.exec(key);
                const target = `${store}/${id.toLowerCase()}/${name}`;
                if (exists(target)) continue;
                const entry = await new Promise((resolve, reject) => {
                    const request = db.transaction('FILE_DATA', 'readonly').objectStore('FILE_DATA').get(key);
                    request.onsuccess = () => resolve(request.result);
                    request.onerror = () => reject(request.error);
                });
                if (entry?.contents) write(target, new Uint8Array(entry.contents));
            }
            await sync(false);
        } finally {
            db.close();
        }
        await new Promise(resolve => {
            const request = indexedDB.deleteDatabase('/tf');
            request.onsuccess = request.onerror = request.onblocked = () => resolve();
        });
    }
    async function snapshot() {
        const state = [];
        for (const name of fs.readdir(root)) {
            if (!saveNames.test(name)) continue;
            const item = `${root}/${name}`;
            const stat = fs.stat(item);
            if (!fs.isDir(stat.mode) && stat.size <= 16 * 1024 * 1024) state.push({name, bytes: fs.readFile(item)});
        }
        await parent.crawl.saveEngineState(gameId, state);
    }
    function flush() {
        if (!fs || !root) return Promise.resolve();
        if (!syncing) syncing = (async () => {
            if (persistent) {
                persistSaves();
                await sync(false);
                await snapshot().catch(console.warn);
                await parent.crawl.saveSaveLocation(gameId, 'persistent').catch(console.warn);
            } else {
                await snapshot();
                await parent.crawl.saveSaveLocation(gameId, 'fallback');
            }
        })().finally(() => { syncing = null; });
        return syncing;
    }
    function configureDevice() {
        const path = `${root}/settings.ini`;
        if (!mobile && !exists(path)) return;
        const original = exists(path) ? fs.readFile(path, {encoding:'utf8'}) : '';
        const newline = original.includes('\r\n') ? '\r\n' : '\n';
        const lines = original.replace(/^\uFEFF/, '').split(/\r?\n/);
        let game = false, found = false;
        const result = [];
        for (const line of lines) {
            const section = /^\s*\[([^\]]+)\]\s*(?:[;#].*)?$/.exec(line);
            if (section) {
                game = section[1].trim().toLowerCase() === 'game';
                result.push(line);
                if (game && !found) {
                    result.push(`ForceDeviceType=${mobile ? 1 : 0}`);
                    found = true;
                }
            } else if (!game || !/^\s*ForceDeviceType\s*=/i.test(line)) {
                result.push(line);
            }
        }
        if (!found) {
            if (result[result.length - 1] !== '') result.push('');
            result.push('[Game]', `ForceDeviceType=${mobile ? 1 : 0}`, '');
        }
        const updated = (original.startsWith('\uFEFF') ? '\uFEFF' : '') + result.join(newline);
        if (updated !== original) write(path, updated);
    }
    async function install() {
        const game = parent.crawl.getPrepared();
        if (!game || !['s1f', 's2a'].includes(game.id)) throw new Error('No prepared game data.');
        fs = Module.FS;
        if (!fs || typeof Module._TF_EngineVersion !== 'function' || Module._TF_EngineVersion() !== 4001 || typeof Module._RSDK_Initialize !== 'function' || typeof Module._TF_EngineState !== 'function' || typeof Module._TF_SetButtons !== 'function') throw new Error('RSDKv4+ is required. The legacy engine cannot run these game versions.');
        gameId = game.id;
        mkdir(store);
        const idbfs = Module.IDBFS || window.IDBFS;
        if (idbfs && typeof idbfs.mount === 'function') {
            let mounted = false;
            try {
                fs.mount(idbfs, {}, store);
                mounted = true;
                await sync(true);
                persistent = true;
            } catch (error) {
                if (mounted) fs.unmount(store);
                console.warn('IDBFS unavailable; using local save snapshots.', error);
            }
        }
        if (persistent) await migrateLegacy().catch(error => console.warn('Legacy save migration failed.', error));
        root = `${work}/${game.id}`;
        mkdir(root);
        if (persistent) restorePersisted();
        const previousLocation = await parent.crawl.loadSaveLocation(gameId).catch(() => null);
        if (!persistent || previousLocation === 'fallback') {
            if (!persistent) console.warn('Using MEMFS with IndexedDB save snapshots.');
            const state = await parent.crawl.loadEngineState(gameId).catch(error => { console.warn(error); return null; });
            if (Array.isArray(state)) {
                if (previousLocation === 'fallback') for (const name of fs.readdir(root)) {
                    if (saveNames.test(name) && !fs.isDir(fs.stat(`${root}/${name}`).mode)) fs.unlink(`${root}/${name}`);
                }
                for (const file of state) {
                    if (saveNames.test(file.name) && file.bytes && !exists(`${root}/${file.name}`)) write(`${root}/${file.name}`, new Uint8Array(file.bytes));
                }
            }
        }
        const pending = await parent.crawl.loadPendingSave(gameId).catch(() => null);
        if (pending) {
            const files = parent.TFSaves.normalize(pending.files);
            if (!files.length) throw new Error('Empty imported save.');
            for (const name of fs.readdir(root)) {
                if (parent.TFSaves.canonical(name) && !fs.isDir(fs.stat(`${root}/${name}`).mode)) fs.unlink(`${root}/${name}`);
            }
            for (const file of files) write(`${root}/${file.name}`, file.bytes);
        }
        send('stage', 'INSTALLING GAME FILES...');
        remove(`${root}/mods`);
        const stamp = `base-${game.id}-source.txt`;
        const baseName = game.id === 's1f' ? 'Sonic 1 Forever' : 'Sonic 2 Absolute';
        const base = `${root}/mods/${baseName}`;
        if (!exists(`${root}/${stamp}`) || fs.readFile(`${root}/${stamp}`, {encoding: 'utf8'}) !== game.payloadHash || !exists(`${base}/Data/Game/GameConfig.bin`) || !exists(`${base}/Scripts/Players/PlayerObject.txt`)) {
            remove(base);
            for (const {name, bytes} of parent.crawl.unpackPayload(game.payload, game.id)) {
                if (/^(Data|Scripts)\//i.test(name)) write(`${base}/${name}`, bytes, true);
            }
            for (const file of ['Data/Game/GameConfig.bin', 'Scripts/Players/PlayerObject.txt']) {
                if (!exists(`${base}/${file}`)) throw new Error(`Missing base game asset: ${file}`);
            }
            write(`${base}/mod.ini`, `Name=${baseName}\nDescription=Team Forever game assets\nAuthor=Team Forever\nVersion=${game.version}\nTxtScripts=true\nSkipStartMenu=true\nDisableFocusPause=3\nActive=true\n`);
            write(`${root}/${stamp}`, game.payloadHash);
        }
        game.payload = null;
        write(`${root}/Data.rsdk`, game.data, true);
        mkdir(`${root}/mods`);
        for (const entry of fs.readdir(`${root}/mods`)) {
            if (/^WebMod_\d+$/.test(entry)) remove(`${root}/mods/${entry}`);
        }
        const lines = ['', '[mods]'];
        send('stage', 'INSTALLING MODS...');
        for (const [i, mod] of game.mods.entries()) {
            const name = `WebMod_${i}`;
            const folder = `${root}/mods/${name}`;
            for (const entry of parent.crawl.unpack(mod.bytes)) {
                if (!entry.name.startsWith(mod.root)) continue;
                const relative = entry.name.slice(mod.root.length);
                if (!relative || relative.toLowerCase() === 'modconfig.ini') continue;
                write(`${folder}/${relative.toLowerCase() === 'mod.ini' ? 'mod.ini' : relative}`, entry.bytes, true);
            }
            mod.bytes = null;
            if (!exists(`${folder}/mod.ini`)) throw new Error(`Mod manifest missing: ${mod.name}`);
            lines.push(`${name}=true`);
        }
        lines.push(`${baseName}=true`, '');
        write(`${root}/mods/modconfig.ini`, lines.join('\n'));
        configureDevice();
        if (persistent || pending) await flush();
        if (pending) {
            await parent.crawl.saveSaveLocation(gameId, persistent ? 'persistent' : 'fallback');
            const currentPending = await parent.crawl.loadPendingSave(gameId);
            if (currentPending?.token === pending.token) await parent.crawl.savePendingSave(gameId, null);
        }
        fs.chdir(root);
        send('stage', 'STARTING GAME...');
        if (typeof Module._TF_AudioBackend !== 'function' || Module._TF_AudioBackend() !== 1) throw new Error('The game engine audio module is incompatible.');
        if (typeof Module._TF_TimingVersion !== 'function' || Module._TF_TimingVersion() !== 1) throw new Error('The game engine timing module is incompatible.');
        try { window.TFAudio?.prepare?.(); } catch (error) { console.warn(error); }
        Module._RSDK_Configure(0, 1);
        if (Module._RSDK_Initialize() !== 1) throw new Error('The game engine could not initialize.');
        await new Promise((resolve, reject) => {
            let ticks = 0;
            healthTimer = setInterval(() => {
                const state = Module._TF_EngineState();
                if (state < 0) { clearInterval(healthTimer); reject(new Error(state === -2 ? 'The game scripts could not be loaded.' : 'Engine stopped during startup.')); }
                else if (++ticks >= 10) { clearInterval(healthTimer); resolve(); }
            }, 100);
        });
        started = true;
        try {
            window.TFAudio?.ready?.();
        } catch (error) {
            console.warn('Audio helper failed:', error);
        }
        healthTimer = setInterval(() => {
            const state = Module._TF_EngineState();
            if (state < 0) { clearInterval(healthTimer); clearInterval(timer); report(state === -2 ? 'The game scripts could not be loaded.' : 'Engine stopped.'); }
        }, 500);
        timer = setInterval(() => flush().catch(error => console.warn(error)), 8000);
        canvas.focus();
        send('ready');
    }
    let leaving = false;
    async function leave() {
        if (leaving) return;
        leaving = true;
        clearInterval(timer);
        try {
            if (syncing) await syncing;
            await flush();
        } catch (e) {
            console.warn(e);
        }
        window.TFAudio?.stop?.();
        clearInterval(healthTimer);
        window.tfRelease();
        send('exit');
    }
    window.addEventListener('message', event => {
        if (event.source === parent && event.origin === location.origin && event.data?.source === 'tf-launcher' && event.data.type === 'leave') leave();
    });
    document.addEventListener('visibilitychange', () => { if (started && document.hidden) flush().catch(console.warn); });
    window.Module = {
        canvas, noInitialRun:true,
        tfAudioPush: (samples, frames) => { try { window.TFAudio?.push?.(samples, frames); } catch (error) { console.warn(error); } },
        tfAudioReport: value => window.TFAudio?.report?.(value),
        locateFile: name => name,
        print: value => { console.log(value); if (/unable to open audio device|failed to create stream|audio context|audio device.*failed/i.test(value)) window.TFAudio?.record?.(value); },
        printErr: value => { console.error(value); if (/audio|sound|vorbis/i.test(value)) window.TFAudio?.record?.(value); },
        onExit: () => { if (started) leave(); },
        onAbort: report,
        onRuntimeInitialized() { install().catch(report); }
    };
    window.addEventListener('error', event => report(event.error || event.message));
    window.addEventListener('unhandledrejection', event => report(event.reason));
    const script = document.createElement('script');
    script.src = 'RSDKv4Plus.js';
    script.onerror = () => report('Game engine script could not load.');
    document.head.append(script);
})();
