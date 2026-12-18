const config = window.launcherConfig;
const screens = [...document.querySelectorAll('.screen')];
const tiles = [...document.querySelectorAll('.tile')];
const headerHome = document.querySelector('#header-home');
const gameScreen = document.querySelector('#game');
const uploadButton = document.querySelector('#upload-button');
const playButton = document.querySelector('#play-button');
const modInput = document.querySelector('#mod-input');
const modList = document.querySelector('#mod-list');
const emptyMods = document.querySelector('#empty-mods');
const modCount = document.querySelector('#mod-count');
const modTools = document.querySelector('#mod-tools');
const enableAllButton = document.querySelector('#mods-enable-all');
const disableAllButton = document.querySelector('#mods-disable-all');
const gameBack = document.querySelector('#game-back');
const bootStatus = document.querySelector('#boot-status');
const saveInput = document.querySelector('#save-input');
const importSaveButton = document.querySelector('#import-save');
const exportSaveButton = document.querySelector('#export-save');
const changeFilesButton = document.querySelector('#change-game-files');
let handlingSave = false;
const bootButtons = [uploadButton, playButton];
const mods = { s1f: [], s2a: [] };
let chosen = 's1f';
let bootSelected = 1;
let importing = false;
let storageQueue = Promise.resolve();
let current = 'boot';
let selected = 0;
let busy = false;
let previousPad = [];
let activePad = null;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const fadeTime = () => matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 420;
const headerScreens = ['select', 'setup', 'game', 'loading'];
const defaultTitle = document.title;
function show(id) {
    current = id;
    const game = ['setup', 'game', 'loading'].includes(id) && chosen && config.games[chosen];
    document.title = game ? `${game.name} \u2014 Team Forever` : defaultTitle;
    document.body.classList.toggle('has-header', headerScreens.includes(id));
    headerHome.disabled = id === 'loading';
    for (const screen of screens) {
        const active = screen.id === id;
        const visible = active || (id === 'setup' && screen.id === 'select');
        screen.classList.toggle('visible', visible);
        screen.inert = !active;
        screen.setAttribute('aria-hidden', String(!active));
    }
}
function select(index, focus = false) {
    selected = (index + tiles.length) % tiles.length;
    tiles.forEach((tile, i) => {
        tile.classList.toggle('selected', i === selected);
        tile.tabIndex = i === selected ? 0 : -1;
    });
    if (focus) tiles[selected].focus({preventScroll: true});
}
async function start() {
    if (current !== 'boot' || busy) return;
    busy = true;
    await restoreMods();
    const index = takeResume();
    if (index >= 0) {
        const veil = document.createElement('div');
        veil.style.cssText = 'position:fixed;inset:0;z-index:2147483646;background:#000;opacity:1;pointer-events:none;transition:opacity 420ms linear';
        document.body.appendChild(veil);
        const lift = () => {
            requestAnimationFrame(() => requestAnimationFrame(() => { veil.style.opacity = '0'; }));
            setTimeout(() => veil.remove(), 600);
        };
        const failsafe = setTimeout(lift, 8000);
        current = 'select';
        busy = false;
        try {
            await new Promise(resolve => setTimeout(resolve, 700));
            await launch(index);
        }
        finally { clearTimeout(failsafe); lift(); }
        return;
    }
    show('select');
    select(0, true);
    busy = false;
}
function focusBoot(index, focus = false) {
    bootSelected = (index + bootButtons.length) % bootButtons.length;
    bootButtons.forEach((button, i) => button.classList.toggle('selected', i === bootSelected));
    if (focus) bootButtons[bootSelected].focus({preventScroll: true});
}
function saveMods(id) {
    const snapshot = mods[id].map(item => ({name: item.file.name, type: item.file.type, lastModified: item.file.lastModified, data: item.bytes, enabled: item.enabled, title: item.title || '', version: item.version || ''}));
    storageQueue = storageQueue.then(() => window.crawl.saveMods(id, snapshot)).catch(() => {
        if (current === 'game' && chosen === id) bootStatus.textContent = 'Mod changes saved for this session only.';
    });
}
async function detach(file) {
    const bytes = await file.arrayBuffer();
    return {file: new File([bytes], file.name, {type: file.type, lastModified: file.lastModified}), bytes};
}
async function withInfo(entry) {
    if (entry.title) return entry;
    try {
        const info = await window.crawl.validateMod(entry.file);
        entry.title = info.name || '';
        entry.version = info.version || '';
    } catch {}
    return entry;
}
function modLabel(item) {
    const base = item.title || item.file.name.replace(/\.zip$/i, '');
    return item.version ? `${base} v${String(item.version).replace(/^v/i, '')}` : base;
}
async function restoreMods() {
    await Promise.all(Object.keys(mods).map(async id => {
        try {
            const saved = await window.crawl.loadMods(id);
            if (!Array.isArray(saved)) return;
            const restored = [];
            for (const item of saved) {
                if (!item) continue;
                try {
                    if (item.data instanceof ArrayBuffer && typeof item.name === 'string') {
                        const file = new File([item.data], item.name, {type: item.type || '', lastModified: item.lastModified || Date.now()});
                        restored.push(await withInfo({file, bytes: item.data, enabled: item.enabled !== false, title: item.title, version: item.version}));
                    } else if (item.file instanceof Blob && typeof item.file.name === 'string') {
                        restored.push(await withInfo({...await detach(item.file), enabled: item.enabled !== false}));
                    }
                } catch {}
            }
            mods[id] = restored;
        } catch {}
    }));
}
function formatSize(bytes) {
    if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
function updateModCount() {
    const list = mods[chosen] || [];
    const on = list.filter(item => item.enabled).length;
    modCount.textContent = list.length ? `${on} of ${list.length} on` : '';
    enableAllButton.disabled = on === list.length;
    disableAllButton.disabled = on === 0;
}
function setAllMods(value) {
    const id = chosen;
    for (const item of mods[id]) item.enabled = value;
    renderMods();
    saveMods(id);
    (value ? disableAllButton : enableAllButton).focus({preventScroll: true});
}
enableAllButton.addEventListener('click', () => setAllMods(true));
disableAllButton.addEventListener('click', () => setAllMods(false));
for (const button of [enableAllButton, disableAllButton]) button.addEventListener('focus', () => bootButtons.forEach(item => item.classList.remove('selected')));
function renderMods() {
    const id = chosen;
    const files = mods[id];
    modList.replaceChildren();
    emptyMods.hidden = files.length > 0;
    modList.hidden = files.length === 0;
    modTools.hidden = files.length === 0;
    updateModCount();
    for (const item of files) {
        const file = item.file;
        const row = document.createElement('li');
        row.className = 'mod-row';
        const toggle = document.createElement('button');
        toggle.className = 'mod-toggle';
        toggle.type = 'button';
        const sw = document.createElement('span');
        sw.className = 'mod-switch';
        sw.setAttribute('aria-hidden', 'true');
        const knob = document.createElement('span');
        knob.className = 'mod-knob';
        sw.append(knob);
        const info = document.createElement('span');
        info.className = 'mod-info';
        const name = document.createElement('span');
        name.className = 'mod-name';
        name.textContent = modLabel(item);
        name.title = file.name;
        const meta = document.createElement('span');
        meta.className = 'mod-meta';
        info.append(name, meta);
        toggle.append(sw, info);
        function update() {
            toggle.setAttribute('aria-pressed', String(item.enabled));
            toggle.setAttribute('aria-label', `${modLabel(item)}, ${item.enabled ? 'enabled' : 'disabled'}`);
            meta.textContent = `${item.enabled ? 'ON' : 'OFF'} \u00b7 ${formatSize(file.size)}`;
            row.classList.toggle('disabled', !item.enabled);
        }
        update();
        toggle.addEventListener('focus', () => bootButtons.forEach(button => button.classList.remove('selected')));
        toggle.addEventListener('click', () => {
            item.enabled = !item.enabled;
            update();
            updateModCount();
            saveMods(id);
        });
        const order = document.createElement('div');
        order.className = 'mod-order';
        const position = files.indexOf(item);
        for (const [offset, label, glyph] of [[-1, 'up', '\u25b2'], [1, 'down', '\u25bc']]) {
            const move = document.createElement('button');
            move.className = `mod-move mod-${label}`;
            move.type = 'button';
            move.textContent = glyph;
            move.disabled = position + offset < 0 || position + offset >= files.length;
            move.setAttribute('aria-label', `Move ${modLabel(item)} ${label}`);
            move.addEventListener('focus', () => bootButtons.forEach(button => button.classList.remove('selected')));
            move.addEventListener('click', () => {
                const list = mods[id];
                const from = list.indexOf(item);
                const to = from + offset;
                if (to < 0 || to >= list.length) return;
                [list[from], list[to]] = [list[to], list[from]];
                renderMods();
                saveMods(id);
                const moved = modList.children[to];
                (moved.querySelector(`.mod-${label}:not(:disabled)`) || moved.querySelector('.mod-move:not(:disabled)'))?.focus({preventScroll: true});
            });
            order.append(move);
        }
        const remove = document.createElement('button');
        remove.className = 'mod-remove';
        remove.type = 'button';
        remove.textContent = '\u00d7';
        remove.setAttribute('aria-label', `Remove ${modLabel(item)}`);
        remove.addEventListener('focus', () => bootButtons.forEach(button => button.classList.remove('selected')));
        remove.addEventListener('click', () => {
            mods[id] = mods[id].filter(entry => entry !== item);
            renderMods();
            bootStatus.textContent = '';
            focusBoot(0, true);
            saveMods(id);
        });
        row.append(toggle, order, remove);
        modList.append(row);
    }
}
async function importMods(files, gameId) {
    if (importing || handlingSave) return;
    importing = true;
    playButton.disabled = true;
    uploadButton.disabled = true;
    const rejected = [];
    let added = 0;
    try {
        for (const file of files) {
            try {
                const list = mods[gameId];
                if (list.some(item => item.file.name.toLowerCase() === file.name.toLowerCase())) continue;
                const info = await window.crawl.validateMod(file);
                const copy = await detach(file);
                list.push({file: copy.file, bytes: copy.bytes, enabled: true, title: info.name || '', version: info.version || ''});
                added++;
            } catch (error) { rejected.push(error.message || 'Invalid mod ZIP.'); }
        }
        if (added) saveMods(gameId);
        if (current !== 'game' || chosen !== gameId) return;
        renderMods();
        bootStatus.textContent = rejected.length ? rejected[0] + (rejected.length > 1 ? ` (+${rejected.length - 1} more)` : '') : added ? '' : 'No new mods added.';
    } finally {
        importing = false;
        playButton.disabled = false;
        uploadButton.disabled = false;
    }
}
async function launch(index) {
    if (current !== 'select') return;
    select(index);
    chosen = tiles[index].dataset.game;
    const tile = tiles[index];
    const game = config.games[chosen];
    gameScreen.classList.toggle('gold', chosen === 's2a');
    gameScreen.classList.toggle('blue', chosen === 's1f');
    document.querySelector('#chosen-logo').src = tile.querySelector('.game-logo').src;
    document.querySelector('#chosen-art').src = tile.querySelector('.game-art').src;
    document.querySelector('#chosen-name').textContent = game.name;
    bootStatus.textContent = '';
    renderMods();
    try {
        await window.portSetup.enter(chosen, tile, game, () => {
            show('game');
            focusBoot(1, true);
        }, () => {
            show('select');
            select(selected, true);
        });
    } catch (error) {
        show('select');
        select(selected, true);
        console.error(error);
        alert(error.message || 'Could not open game setup. Please refresh the page.');
    }
}
function resetAfterGame() {
    busy = false;
    importing = false;
    handlingSave = false;
    for (const button of [importSaveButton, exportSaveButton, playButton, uploadButton]) button.disabled = false;
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
}
function play() {
    if (current !== 'game' || busy || importing || handlingSave) return;
    busy = true;
    const id = chosen;
    const game = config.games[id];
    const screen = document.querySelector('#loading');
    screen.classList.toggle('gold', id === 's2a');
    screen.classList.toggle('blue', id === 's1f');
    document.querySelector('#crawl-logo').src = document.querySelector('#chosen-logo').src;
    document.querySelector('#crawl-art').src = document.querySelector('#chosen-art').src;
    document.querySelector('#crawl-name').textContent = game.name;
    show('loading');
    window.crawl.open(id, game, mods[id].filter(item => item.enabled).map(item => item.file), () => {
        resetAfterGame();
        show('game');
        focusBoot(1, true);
    });
}
function back() {
    if (current !== 'game' || handlingSave || busy) return;
    show('select');
    select(selected, true);
}
gameBack.addEventListener('click', back);
function action(key) {
    if (confirmDialog.open) {
        const buttons = [...confirmDialog.querySelectorAll('button')];
        const i = buttons.indexOf(document.activeElement);
        if (key === 'back') confirmDialog.close('no');
        else if (key === 'prev' || key === 'next') buttons[(i + (key === 'prev' ? -1 : 1) + buttons.length) % buttons.length].focus();
        else (buttons[i] || buttons[0]).click();
        return true;
    }
    if (current === 'loading' && key === 'back') { window.crawl.close(); return true; }
    if (current === 'setup') return window.portSetup.action(key);
    if (busy || handlingSave) return false;
    if (current === 'select') {
        if (key === 'prev' || key === 'next') { select(selected + (key === 'prev' ? -1 : 1), true); return true; }
        if (key === 'confirm') { launch(selected); return true; }
    }
    if (current === 'game') {
        if (key === 'back') { back(); return true; }
        const controls = [uploadButton, playButton, ...(modTools.hidden ? [] : [enableAllButton, disableAllButton]), ...modList.querySelectorAll('.mod-toggle, .mod-move, .mod-remove'), importSaveButton, exportSaveButton, changeFilesButton, gameBack].filter(button => !button.disabled);
        const index = controls.indexOf(document.activeElement);
        if (key === 'prev' || key === 'next') {
            const next = controls[(Math.max(0, index) + (key === 'prev' ? -1 : 1) + controls.length) % controls.length];
            if (!bootButtons.includes(next)) bootButtons.forEach(button => button.classList.remove('selected'));
            next.focus({preventScroll: true});
            if (!bootButtons.includes(next)) next.scrollIntoView({block: 'nearest'});
            return true;
        }
        if (key === 'confirm') { (controls[index] || bootButtons[bootSelected]).click(); return true; }
    }
    return false;
}
const confirmDialog = document.querySelector('#confirm-dialog');
function askConfirm(title, lines, yesLabel) {
    return new Promise(resolve => {
        confirmDialog.querySelector('#confirm-title').textContent = title;
        confirmDialog.querySelector('#confirm-body').replaceChildren(...lines.map(text => Object.assign(document.createElement('p'), {textContent: text})));
        confirmDialog.querySelector('.confirm-yes').textContent = yesLabel;
        confirmDialog.returnValue = 'no';
        confirmDialog.addEventListener('close', () => resolve(confirmDialog.returnValue === 'yes'), {once: true});
        confirmDialog.showModal();
        confirmDialog.querySelector('.confirm-no').focus();
    });
}
async function saveAction(operation) {
    if (current !== 'game' || busy || importing || handlingSave) return;
    const id = chosen;
    handlingSave = true;
    for (const button of [importSaveButton, exportSaveButton, playButton, uploadButton]) button.disabled = true;
    try { await operation(id); }
    catch (error) { bootStatus.textContent = error.message || 'Save operation failed.'; }
    finally {
        handlingSave = false;
        for (const button of [importSaveButton, exportSaveButton, playButton, uploadButton]) button.disabled = false;
    }
}
importSaveButton.addEventListener('click', () => { if (!importing && !handlingSave) saveInput.click(); });
saveInput.addEventListener('change', () => {
    const file = saveInput.files[0];
    saveInput.value = '';
    if (!file) return;
    saveAction(async id => {
        const imported = await window.TFSaves.parse(id, file);
        const previous = await window.TFSaves.read(id);
        const name = config.games[id].name;
        const intro = imported.raw ? `This is a native save file (BIN), so it doesn't say which game it belongs to. Only import it if it came from ${name}.` : `This save will be imported to ${name}.`;
        if (!await askConfirm('Import save data?', [intro, 'It will overwrite your current progress for this game. Export a backup first if you want to keep it.'], 'IMPORT SAVE')) { bootStatus.textContent = 'Save import cancelled.'; return; }
        await window.TFSaves.stage(id, window.TFSaves.merge(previous, imported));
        bootStatus.textContent = 'Save imported. It will be applied when you press PLAY.';
    });
});
exportSaveButton.addEventListener('click', () => saveAction(async id => {
    const files = await window.TFSaves.read(id);
    window.TFSaves.download(id, window.TFSaves.archive(id, files));
    bootStatus.textContent = 'Save backup exported.';
}));
for (const button of [importSaveButton, exportSaveButton]) button.addEventListener('focus', () => bootButtons.forEach(item => item.classList.remove('selected')));
changeFilesButton.addEventListener('click', async () => {
    if (busy || importing || handlingSave || current !== 'game') return;
    if (!await askConfirm('Change game files?', ['This removes the game files you added so you can upload new ones.', 'Your saves and uploaded mods will be kept.'], 'CHANGE FILES')) return;
    busy = true;
    try {
        await window.crawl.resetSource(chosen);
        show('select');
    } catch (error) {
        bootStatus.textContent = error.message || 'Could not reset game files.';
    } finally { busy = false; }
    if (current === 'select') launch(selected);
});
document.querySelector('#setup').addEventListener('click', event => {
    if (event.target.id === 'setup' && current === 'setup') window.portSetup.action('back');
});
headerHome.addEventListener('click', () => {
    if (current === 'setup') window.portSetup.action('back');
    else if (current === 'game') back();
});
playButton.addEventListener('click', play);
uploadButton.addEventListener('click', () => modInput.click());
modInput.addEventListener('change', () => {
    const files = [...modInput.files];
    modInput.value = '';
    if (files.length) importMods(files, chosen);
});
uploadButton.addEventListener('dragover', event => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; });
uploadButton.addEventListener('drop', event => { event.preventDefault(); importMods([...event.dataTransfer.files], chosen); });
bootButtons.forEach((button, i) => {
    button.addEventListener('focus', () => focusBoot(i));
    button.addEventListener('pointermove', event => { if (event.pointerType === 'mouse') focusBoot(i); });
});
tiles.forEach((tile, i) => {
    tile.addEventListener('pointermove', event => { if (event.pointerType === 'mouse') select(i); });
    tile.addEventListener('focus', () => select(i));
    tile.addEventListener('click', () => launch(i));
});
document.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
    if (current === 'setup' && (document.querySelector('#setup dialog[open]') || event.target instanceof HTMLButtonElement && (event.key === 'Enter' || event.key === ' '))) return;
    if (current === 'game' && event.target instanceof HTMLButtonElement && (event.key === 'Enter' || event.key === ' ')) return;
    const keys = {ArrowLeft:'prev',ArrowUp:'prev',ArrowRight:'next',ArrowDown:'next',Enter:'confirm',' ':'confirm',Escape:'back',Backspace:'back'};
    if (keys[event.key] && action(keys[event.key])) event.preventDefault();
});
function pollGamepad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = Array.from(pads).find(item => item && item.connected);
    if (pad) {
        const pressed = i => Boolean(pad.buttons[i]?.pressed);
        const x = pad.axes[0] || 0;
        const y = pad.axes[1] || 0;
        const states = [pressed(14) || pressed(12) || x < -0.65 || y < -0.65, pressed(15) || pressed(13) || x > 0.65 || y > 0.65, pressed(0) || pressed(9), pressed(1)];
        if (activePad !== pad.index) { previousPad = []; activePad = pad.index; }
        const keys = ['prev','next','confirm','back'];
        const index = states.findIndex((value, i) => value && !previousPad[i]);
        if (index >= 0) action(keys[index]);
        previousPad = states;
    } else { previousPad = []; activePad = null; }
    requestAnimationFrame(pollGamepad);
}
(() => {
    const $ = id => document.getElementById(`setup-${id}`);
    const screen = document.getElementById('setup');
    const status = $('status');
    const why = $('why-dialog');
    const controls = ['apk', 'installer', 'why'].map($);
    let done = {data: false, payload: false};
    let gameId, onReady, onBack, working = false, selected = 0, checking = false, visit = 0;
    if (!window.launcherConfig.allowInstaller) {
        $('installer').hidden = true;
        $('installer-file').disabled = true;
        $('installer-info').hidden = true;
        $('pack-file').accept = '.zip';
    }
    function message(text, error = false) {
        status.textContent = text;
        status.hidden = !text;
        status.classList.toggle('error', error);
    }
    function enable() {
        for (const button of controls) button.disabled = (button === $('apk') && done.data) || (button === $('installer') && done.payload);
    }
    function available() {
        return controls.filter(button => !button.hidden && !button.disabled);
    }
    function focus(button, move = true) {
        controls.forEach(item => item.classList.toggle('selected', item === button));
        selected = available().indexOf(button);
        if (move) button.focus({preventScroll: true});
    }
    function finish(persistent = true) {
        if (why.open) why.close();
        onReady();
        if (!persistent) document.getElementById('boot-status').textContent = 'Browser storage unavailable. Game files are available for this session only.';
    }
    function next(state, defaultError = "") {
        done = {data: state.data, payload: state.payload};
        enable();
        if (state.data && state.payload) {
            finish(state.persistent);
            return;
        }
        if (!state.data) {
            message('Team Forever files ready. Select your original APK/RSDK.');
            focus($('apk'));
        } else {
            message(defaultError || 'Original game data ready. Team Forever files are still required.', Boolean(defaultError));
            focus($('installer'));
        }
    }
    function picker(type) {
        if (working || checking) return;
        const input = $(type + '-file');
        if (!input || input.disabled) return;
        input.value = '';
        input.click();
    }
    const requiredName = {s1f: 'SonicForever', s2a: 'Sonic2Absolute'};
    async function importFile(type, file) {
        if (working || checking || !file) return;
        if (type === 'installer' || type === 'pack') {
            if (!/\.exe$/i.test(file.name)) {
                message(`Only the game's setup .exe is accepted. ZIP and MSI files can't be used.`, true);
                focus($('installer'));
                return;
            }
        }
        if ((type === 'installer' || type === 'pack') && requiredName[gameId]) {
            const squash = text => text.toLowerCase().replace(/[^a-z0-9]/g, '');
            if (!squash(file.name).includes(squash(requiredName[gameId]))) {
                message(`Wrong file for ${config.games[gameId].name}. Select its setup EXE; the file name must contain "${requiredName[gameId]}".`, true);
                focus($('installer'));
                return;
            }
        }
        working = true;
        for (const button of controls) button.disabled = true;
        message('Checking game files...');
        let state, defaultError = "";
        try {
            await new Promise(resolve => setTimeout(resolve, 0));
            state = await window.crawl.importSource(gameId, type, file, text => message(text));
            if (state.data && !state.payload && config.games[gameId].defaultPayload) {
                try { state = await window.crawl.loadDefaultPayload(gameId, text => message(text)); }
                catch (error) { defaultError = error.message || 'Default game files could not be loaded.'; }
            }
        } catch (error) {
            console.error('Game file import:', error);
            message(error.message || 'Unable to import game files.', true);
        } finally {
            working = false;
            enable();
        }
        if (state) next(state, defaultError);
        else focus($(type === 'pack' ? 'installer' : type === 'rsdk' ? 'apk' : type));
    }
    async function enter(id, tile, game, ready, back) {
        const token = ++visit;
        gameId = id;
        done = {data: false, payload: false};
        onReady = ready;
        onBack = back;
        screen.classList.toggle('gold', id === 's2a');
        screen.classList.toggle('blue', id === 's1f');
        $('art').src = tile.querySelector('.game-art').src;
        $('logo').src = tile.querySelector('.game-logo').src;
        $('name').textContent = game.name;
        $('why-distribution').textContent = game.defaultPayload ? 'Redistributing copyrighted game files without permission can be illegal. This website does not distribute original SEGA game data.' : 'Redistributing copyrighted game files without permission can be illegal. To respect SEGA’s rights and Team Forever’s work, this website does not distribute or automatically download the game files.';
        $('why-files').textContent = game.defaultPayload ? 'Provide your own legally obtained APK or Data.RSDK. The matching Team Forever files are supplied by this website. Original game data is processed locally in your browser.' : 'You must provide your own legally obtained APK or Data.RSDK file and the matching Team Forever game files. Files are processed locally in your browser.';
        checking = true;
        for (const button of controls) button.disabled = button.id !== 'setup-why';
        message('Checking saved game files...');
        focus($('why'), false);
        try {
            if (typeof window.crawl?.ready !== 'function' || typeof window.crawl?.importSource !== 'function') {
                throw new Error('Game setup is currently unavailable. Please refresh the page and try again.');
            }
            let timer;
            let state = await Promise.race([
                window.crawl.ready(id),
                new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Storage check timed out. Go back and try again.')), 7500); })
            ]).finally(() => clearTimeout(timer));
            if (token !== visit) return;
            let defaultError = '';
            if (state.data && !state.payload && game.defaultPayload) {
                try { state = await window.crawl.loadDefaultPayload(id, text => { if (token === visit) message(text); }); }
                catch (error) { defaultError = error.message || 'Default game files could not be loaded.'; }
            }
            if (token !== visit) return;
            message('');
            if (state.data && state.payload) { finish(); return; }
            done = {data: state.data, payload: state.payload};
            show('setup');
            enable();
            focus($('apk'));
            if (state.data || state.payload) next(state, defaultError);
        } catch (error) {
            if (token !== visit) return;
            console.error('Game file storage:', error);
            show('setup');
            message(error.message || 'Could not check saved game files. Please refresh the page.', true);
        } finally {
            if (token === visit) {
                checking = false;
                enable();
            }
        }
    }
    function back() {
        if (working) return;
        visit++;
        checking = false;
        if (why.open) why.close();
        onBack();
    }
    for (const type of ['apk', 'installer', 'pack']) {
        const input = $(type + '-file');
        input.addEventListener('change', () => {
            const file = input.files[0];
            input.value = '';
            importFile(type === 'apk' && /\.(rsdk|xmf)$/i.test(file?.name || '') ? 'rsdk' : type, file);
        });
    }
    $('apk').addEventListener('click', () => picker('apk'));
    $('installer').addEventListener('click', () => picker('installer'));
    $('why').addEventListener('click', () => { if (!working) why.showModal(); });
    for (const button of controls) {
        button.addEventListener('focus', () => focus(button, false));
        button.addEventListener('pointermove', event => { if (event.pointerType === 'mouse' && !working) focus(button, false); });
    }
    function action(key) {
        if (working) return false;
        const dialog = why.open ? why : null;
        if (dialog) {
            if (key === 'back') { dialog.close(); return true; }
            const buttons = [...dialog.querySelectorAll('button')];
            const i = buttons.indexOf(document.activeElement);
            if (key === 'prev' || key === 'next') { buttons[(i + (key === 'prev' ? -1 : 1) + buttons.length) % buttons.length].focus(); return true; }
            if (key === 'confirm') { (buttons[i] || buttons[0]).click(); return true; }
            return false;
        }
        if (key === 'back') { back(); return true; }
        const buttons = available();
        const index = buttons.indexOf(document.activeElement);
        const i = index >= 0 ? index : Math.max(0, selected);
        if (key === 'prev' || key === 'next') { focus(buttons[(i + (key === 'prev' ? -1 : 1) + buttons.length) % buttons.length]); return true; }
        if (key === 'confirm') { buttons[i]?.click(); return true; }
        return false;
    }
    window.portSetup = {enter, action};
})();

function takeResume() {
    let id = null;
    try {
        id = sessionStorage.getItem('tf-resume');
        sessionStorage.removeItem('tf-resume');
    } catch {}
    return tiles.findIndex(tile => tile.dataset.game === id);
}

select(0);
requestAnimationFrame(pollGamepad);
start();
