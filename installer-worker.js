const limit = 256 * 1024 * 1024;
const text = new TextDecoder('utf-16le');
const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const sig = (bytes, values) => values.every((value, i) => bytes[i] === value);
const isZip = bytes => sig(bytes, [80,75,3,4]);
const isCab = bytes => sig(bytes, [77,83,67,70]);
const isCompound = bytes => sig(bytes, [208,207,17,224,161,177,26,225]);
const is7z = bytes => sig(bytes, [55,122,188,175,39,28]);
const isExe = bytes => sig(bytes, [77,90]);
const base = name => name.replace(/\\/g, '/').split('/').pop();
function gameOf(name) {
    const clean = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (/sonic(?:1)?forever/.test(clean)) return 's1f';
    if (/sonic(?:2)?absolute/.test(clean)) return 's2a';
    return null;
}
function safeName(name) {
    return typeof name === 'string' && name.length <= 2048 && !/^[-@]/.test(name) && !/[\\:*?\x00-\x1f]/.test(name) && !name.split('/').some(part => !part || part === '.' || part === '..');
}
async function inflate(blob, max) {
    const reader = blob.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const chunks = [];
    let size = 0;
    try {
        for (;;) {
            const {done, value} = await reader.read();
            if (done) break;
            size += value.length;
            if (size > max) throw new Error('Installer entry exceeds the extraction limit.');
            chunks.push(value);
        }
        return new Blob(chunks);
    } finally { await reader.cancel().catch(() => {}); }
}
async function electronArchive(blob) {
    if (typeof DecompressionStream !== 'function') return null;
    const scan = new Uint8Array(await blob.slice(0, Math.min(blob.size, 8 * 1024 * 1024)).arrayBuffer());
    if (!isExe(scan)) return null;
    const v = view(scan);
    const marker = [239,190,173,222,78,117,108,108,115,111,102,116,73,110,115,116];
    for (let offset = 512; offset + 32 <= scan.length; offset += 512) {
        if (!sig(scan.subarray(offset + 4), marker)) continue;
        const headerSize = v.getUint32(offset + 20, true);
        const length = v.getUint32(offset + 28, true);
        const packed = length & 0x7fffffff;
        const start = offset + 32;
        if (!headerSize || headerSize > 4 * 1024 * 1024 || !packed || packed > 4 * 1024 * 1024 || start + packed > blob.size) return null;
        try {
            const source = blob.slice(start, start + packed);
            const header = new Uint8Array(await (length >>> 31 ? await inflate(source, headerSize) : source).arrayBuffer());
            if (header.length !== headerSize || header.length < 44) return null;
            const h = view(header);
            const commands = h.getUint32(20, true), count = h.getUint32(24, true);
            const strings = h.getUint32(28, true), end = h.getUint32(36, true);
            if (commands < 44 || count > 100000 || commands + count * 28 > strings || strings >= end || end > header.length || h.getUint16(strings, true) !== 0) return null;
            const dataStart = start + packed;
            for (let i = 0; i < count; i++) {
                const pos = commands + i * 28;
                if (h.getUint32(pos, true) !== 20) continue;
                const nameStart = strings + h.getUint32(pos + 8, true) * 2;
                if (nameStart >= end) continue;
                let nameEnd = nameStart;
                while (nameEnd + 2 <= end && h.getUint16(nameEnd, true)) nameEnd += 2;
                const name = text.decode(header.subarray(nameStart, nameEnd));
                if (!/^app-(?:64|32|arm64)\.7z$/i.test(base(name))) continue;
                const entry = dataStart + h.getUint32(pos + 12, true);
                if (entry + 4 > blob.size) continue;
                const size = new DataView(await blob.slice(entry, entry + 4).arrayBuffer()).getUint32(0, true);
                const bytes = size & 0x7fffffff;
                if (!bytes || bytes > limit || entry + 4 + bytes > blob.size) continue;
                const part = blob.slice(entry + 4, entry + 4 + bytes);
                const archive = size >>> 31 ? await inflate(part, limit) : part;
                if (is7z(new Uint8Array(await archive.slice(0, 6).arrayBuffer()))) return archive;
            }
        } catch { return null; }
    }
    return null;
}
async function gameZip(blob) {
    if (blob.size < 22 || blob.size > limit) return false;
    const tailOffset = Math.max(0, blob.size - 65557);
    const tail = new Uint8Array(await blob.slice(tailOffset).arrayBuffer());
    const t = view(tail);
    let end = tail.length - 22;
    while (end >= 0 && (t.getUint32(end,true) !== 0x06054b50 || end + 22 + t.getUint16(end+20,true) !== tail.length)) end--;
    if (end < 0 || t.getUint16(end+4,true) || t.getUint16(end+6,true)) return false;
    const count = t.getUint16(end+10,true), size = t.getUint32(end+12,true), start = t.getUint32(end+16,true);
    if (!count || count > 20000 || size > 16 * 1024 * 1024 || start + size > tailOffset + end) return false;
    const bytes = new Uint8Array(await blob.slice(start,start+size).arrayBuffer());
    const d = view(bytes), decoder = new TextDecoder(), entries = [];
    let pos = 0;
    for (let i=0; i<count; i++) {
        if (pos+46 > bytes.length || d.getUint32(pos,true) !== 0x02014b50) return false;
        const length = d.getUint16(pos+28,true), extra = d.getUint16(pos+30,true), comment = d.getUint16(pos+32,true);
        if (pos+46+length+extra+comment > bytes.length) return false;
        entries.push({name:decoder.decode(bytes.subarray(pos+46,pos+46+length))});
        pos += 46+length+extra+comment;
    }
    return looseFiles(entries).length > 0;
}
function listEntries(lines) {
    const entries = [];
    let entry = null;
    function add() {
        if (entry && safeName(entry.name) && Number.isSafeInteger(entry.size) && entry.size >= 0 && !entry.folder && !entry.link) entries.push(entry);
        entry = null;
    }
    for (const line of lines.join('\n').split(/\r?\n/)) {
        if (line.startsWith('Path = ')) {
            add();
            entry = {name: line.slice(7)};
        } else if (entry && line.startsWith('Size = ')) entry.size = Number(line.slice(7));
        else if (entry && (line === 'Folder = +' || /^Attributes = D/.test(line))) entry.folder = true;
        else if (entry && /^(Symbolic Link|Hard Link) = /.test(line)) entry.link = true;
    }
    add();
    if (entries.length > 20000) throw new Error('Too many installer entries.');
    return entries;
}
function msiNames(streams) {
    const find = name => streams.find(item => base(item.name).replace(/^[!\[\]#]+|[\[\]]+$/g, '').toLowerCase() === name.toLowerCase())?.bytes;
    const pool = find('_StringPool'), data = find('_StringData'), file = find('File');
    const result = new Map();
    if (!pool || !data || !file || pool.length < 4 || pool.length % 4) return result;
    try {
        const p = view(pool), f = view(file);
        const wide = Boolean(p.getUint16(2, true) & 0x8000);
        const width = wide ? 3 : 2;
        const code = p.getUint16(0, true);
        const decoder = new TextDecoder(code === 65001 ? 'utf-8' : code === 1200 ? 'utf-16le' : 'windows-1252');
        const strings = [''];
        let offset = 0;
        for (let i = 4; i < pool.length; i += 4) {
            let length = p.getUint16(i, true);
            if (!length && p.getUint16(i + 2, true)) {
                i += 4;
                if (i + 4 > pool.length) return result;
                length = p.getUint32(i, true);
            }
            if (offset + length > data.length) return result;
            strings.push(decoder.decode(data.subarray(offset, offset + length)));
            offset += length;
        }
        const rowSize = width * 5 + 8;
        if (!file.length || file.length % rowSize) return result;
        const rows = file.length / rowSize;
        const ref = pos => f.getUint16(pos, true) + (wide ? file[pos + 2] * 65536 : 0);
        for (let i = 0; i < rows; i++) {
            const id = strings[ref(i * width)];
            const name = strings[ref((rows * 2 + i) * width)]?.split('|').pop();
            if (id && name && safeName(name) && !name.includes('/')) result.set(id.toLowerCase(), name);
        }
    } catch { return new Map(); }
    return result;
}
function payloadCandidates(entries, id, names = new Map()) {
    const mapped = entries.map(entry => ({...entry, label: names.get(base(entry.name).toLowerCase()) || entry.name}));
    const packs = mapped.filter(entry => /\.(data|zip)$/i.test(entry.label) && entry.size > 0);
    const wrong = packs.filter(entry => gameOf(entry.label) && gameOf(entry.label) !== id);
    const matching = packs.filter(entry => gameOf(entry.label) === id);
    const neutral = packs.filter(entry => !gameOf(entry.label));
    const nested = mapped.filter(entry => /\.(7z|cab|exe|msi)$/i.test(entry.label) && entry.size > 0 && (!gameOf(entry.label) || gameOf(entry.label) === id));
    return {packs: [...matching, ...neutral].sort((a,b) => Number(gameOf(b.label) === id) - Number(gameOf(a.label) === id)), nested, wrong};
}
function looseFiles(entries) {
    const marker = 'data/game/gameconfig.bin';
    const roots = entries.filter(entry => entry.name.toLowerCase().endsWith(marker)).map(entry => entry.name.slice(0, -marker.length)).filter(root => !root || root.endsWith('/'));
    const matches = roots.filter(root => entries.some(entry => entry.name.toLowerCase() === (root + 'scripts/players/playerobject.txt').toLowerCase()));
    if (matches.length !== 1) return [];
    const root = matches[0];
    return entries.filter(entry => entry.name.toLowerCase().startsWith(root.toLowerCase()) && /^(data\/|scripts\/|mod\.ini$|data\.rsdk(?:\.xmf)?$)/i.test(entry.name.slice(root.length)) && safeName(entry.name));
}
const crcTable = Uint32Array.from({length:256}, (_, n) => {
    for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
});
function crc(bytes) {
    let n = 0xffffffff;
    for (const byte of bytes) n = crcTable[(n ^ byte) & 255] ^ (n >>> 8);
    return (n ^ 0xffffffff) >>> 0;
}
function makeZip(files) {
    const local = [], central = [], paths = new Set(), encoder = new TextEncoder();
    let offset = 0, centralSize = 0;
    if (!files.length || files.length > 20000) throw new Error('No supported game files in the installer.');
    for (const file of files) {
        if (!safeName(file.name) || paths.has(file.name.toLowerCase())) throw new Error('Unsafe or duplicate installer file path.');
        paths.add(file.name.toLowerCase());
        const name = encoder.encode(file.name), bytes = file.bytes, sum = crc(bytes);
        const a = new Uint8Array(30 + name.length), b = new Uint8Array(46 + name.length), h = view(a), d = view(b);
        h.setUint32(0,0x04034b50,true); h.setUint16(4,20,true); h.setUint16(6,0x800,true); h.setUint32(14,sum,true); h.setUint32(18,bytes.length,true); h.setUint32(22,bytes.length,true); h.setUint16(26,name.length,true); a.set(name,30);
        d.setUint32(0,0x02014b50,true); d.setUint16(4,20,true); d.setUint16(6,20,true); d.setUint16(8,0x800,true); d.setUint32(16,sum,true); d.setUint32(20,bytes.length,true); d.setUint32(24,bytes.length,true); d.setUint16(28,name.length,true); d.setUint32(42,offset,true); b.set(name,46);
        local.push(a,bytes); central.push(b); offset += a.length + bytes.length; centralSize += b.length;
        if (offset + centralSize + 22 > limit) throw new Error('Game files exceed 256 MB.');
    }
    const end = new Uint8Array(22), e = view(end);
    e.setUint32(0,0x06054b50,true); e.setUint16(8,files.length,true); e.setUint16(10,files.length,true); e.setUint32(12,centralSize,true); e.setUint32(16,offset,true);
    return new Blob([...local,...central,end], {type:'application/zip'});
}


class InstallerUnavailable extends Error {}
let factory;
let wasmBinary;
const workerBase = new URL('.', self.location.href);
async function readDependency(name) {
    const url = new URL(name + '?v=2.0.3', workerBase);
    let response;
    try { response = await fetch(url, {cache:'no-store'}); }
    catch (error) { throw new InstallerUnavailable(`${name}: ${error.message}`); }
    if (!response.ok) throw new InstallerUnavailable(`${name}: HTTP ${response.status}`);
    return response;
}
const say = text => postMessage({type:'progress', text});
const header = async blob => new Uint8Array(await blob.slice(0, 16).arrayBuffer());
async function sevenZip() {
    if (!factory) {
        const script = await readDependency('7zz.es6.js');
        if (!/javascript|ecmascript/i.test(script.headers.get('content-type') || '')) throw new InstallerUnavailable('Invalid JavaScript content type.');
        try { factory = (await import(new URL('7zz.es6.js?v=2.0.3', workerBase).href)).default; }
        catch (error) { throw new InstallerUnavailable('7-Zip module: ' + error.message); }
        if (typeof factory !== 'function') throw new InstallerUnavailable('Invalid 7-Zip JavaScript module.');
        wasmBinary = new Uint8Array(await (await readDependency('7zz.wasm')).arrayBuffer());
        if (!sig(wasmBinary, [0,97,115,109,1,0,0,0])) throw new InstallerUnavailable('Invalid WebAssembly file.');
    }
    return factory;
}
async function command(blob, extension, args) {
    const SevenZip = await sevenZip();
    const logs = [];
    let zip;
    try {
        zip = await SevenZip({wasmBinary, noInitialRun:true, noExitRuntime:true, print:line=>logs.push(line), printErr:line=>logs.push(line), locateFile:name=>new URL(name, workerBase).href});
    } catch (error) { throw new InstallerUnavailable('7-Zip initialization: ' + error.message); }
    const fs = zip.FS;
    const filename = 'archive.' + extension;
    const input = '/input/' + filename;
    fs.mkdir('/input'); fs.mkdir('/output');
    if (zip.WORKERFS) fs.mount(zip.WORKERFS, {blobs:[{name:filename,data:blob}]}, '/input');
    else fs.writeFile(input, new Uint8Array(await blob.arrayBuffer()));
    let code;
    try { code = await zip.callMain(args(input)); }
    catch (error) { if (typeof error?.status !== 'number') throw error; code = error.status; }
    if (typeof code === 'number' && code > 1 || logs.some(line=>/^ERROR:/i.test(line))) throw new Error('Could not read the installer archive.');
    return {fs, logs};
}
async function list(blob, extension) {
    const {logs} = await command(blob, extension, input=>['l','-slt','-ba','-bd','-sccUTF-8','--',input]);
    return listEntries(logs);
}
async function extract(blob, extension, entries) {
    const total = entries.reduce((sum,entry)=>sum+entry.size,0);
    if (!entries.length || total > limit || entries.some(entry=>entry.size > limit)) throw new Error('Installer extraction exceeds 256 MB.');
    const {fs} = await command(blob, extension, input=>['x','-y','-bd','-bb0','-spd','-sccUTF-8','-o/output','--',input,...entries.map(entry=>entry.name)]);
    const files = [];
    for (const entry of entries) {
        const path = '/output/' + entry.name;
        try {
            const stat = fs.lstat(path);
            if (!fs.isFile(stat.mode) || stat.size !== entry.size) continue;
            files.push({...entry,bytes:fs.readFile(path)});
        } catch {}
    }
    return files;
}
let remaining = 512 * 1024 * 1024;
let rounds = 0;
async function findGame(blob, id, depth = 0, names = new Map()) {
    if (depth > 4 || ++rounds > 12 || !blob.size || blob.size > limit || (remaining -= blob.size) < 0) throw new Error('Installer nesting or extraction limit reached.');
    const magic = await header(blob);
    if (isZip(magic)) { if (await gameZip(blob)) return blob; if (depth) throw new Error('ZIP does not contain Team Forever game files.'); }
    if (isExe(magic)) {
        const nested = await electronArchive(blob);
        if (nested) return findGame(nested, id, depth+1);
    }
    const extension = isZip(magic) ? 'zip' : is7z(magic) ? '7z' : isCab(magic) ? 'cab' : isCompound(magic) ? 'msi' : isExe(magic) ? 'exe' : null;
    if (!extension) throw new Error('Not a supported Windows installer archive.');
    say(extension === 'msi' ? 'Reading MSI package...' : extension === 'cab' ? 'Extracting embedded cabinet...' : 'Reading installer contents...');
    const entries = await list(blob, extension);
    if (!entries.length) throw new Error('No readable files found in this installer.');
    if (extension === 'msi') {
        const streams = await extract(blob, extension, entries.filter(entry=>entry.size > 0));
        const mapping = msiNames(streams);
        const {packs, wrong} = payloadCandidates(streams, id, mapping);
        if (wrong.length && !packs.some(entry=>gameOf(entry.label) === id)) throw new Error('This installer belongs to the other game.');
        for (const entry of packs) {
            if (!isZip(entry.bytes)) continue;
            const archive = new Blob([entry.bytes]);
            if (await gameZip(archive)) return archive;
        }
        const embedded = streams.filter(entry=>isCab(entry.bytes) || is7z(entry.bytes) || isExe(entry.bytes));
        if (!embedded.length) throw new Error('This MSI has no supported embedded game payload. External cabinets are not supported.');
        let failure;
        for (const entry of embedded) {
            try { return await findGame(new Blob([entry.bytes]), id, depth+1, mapping); }
            catch (error) { if (/other game/i.test(error.message)) throw error; failure = error; }
        }
        throw failure || new Error('No game files found in the MSI.');
    }
    const {packs,nested,wrong} = payloadCandidates(entries,id,names);
    if (wrong.length && !packs.some(entry=>gameOf(entry.label) === id)) throw new Error('This installer belongs to the other game.');
    say('Extracting Team Forever game files...');
    for (const entry of packs) {
        const [file] = await extract(blob,extension,[entry]);
        if (file && isZip(file.bytes)) {
            const archive = new Blob([file.bytes]);
            if (await gameZip(archive)) return archive;
        }
    }
    const loose = looseFiles(entries);
    if (loose.length) {
        const files = await extract(blob,extension,loose);
        if (files.length !== loose.length) throw new Error('Some game files could not be extracted.');
        return makeZip(files);
    }
    let failure;
    for (const entry of nested) {
        const [file] = await extract(blob,extension,[entry]);
        if (!file) continue;
        try { return await findGame(new Blob([file.bytes]),id,depth+1,names); }
        catch (error) { if (/other game/i.test(error.message)) throw error; failure = error; }
    }
    throw failure || new Error('Team Forever Data and Scripts were not found in this installer.');
}
self.onmessage = async ({data}) => {
    try {
        if (!['s1f','s2a'].includes(data.id) || !data.file) throw new Error('Invalid installer request.');
        const expected = gameOf(data.file.name);
        if (expected && expected !== data.id) throw new Error('This installer belongs to the other game.');
        say('Starting installer extractor...');
        await sevenZip();
        const blob = await findGame(data.file,data.id);
        const bytes = await blob.arrayBuffer();
        postMessage({type:'done',bytes},[bytes]);
    } catch (error) {
        console.error('Installer extraction:', error);
        const text = error?.message || '';
        let message = 'Could not read this installer. Please try another file.';
        if (/other game/i.test(text)) message = 'This file belongs to a different game.';
        else if (/limit|256 MB|too many/i.test(text)) message = 'This installer exceeds the supported extraction limits.';
        else if (/not a supported|external cabinets/i.test(text)) message = 'This installer format is not supported.';
        else if (/not found|no supported game files|does not contain|no game files/i.test(text)) message = 'Team Forever game files were not found in this installer.';
        postMessage({type:'error', text:message, unavailable:error instanceof InstallerUnavailable});
    }
};
