(() => {
    let retry = 0;
    const Audio = window.AudioContext || window.webkitAudioContext;
    const errors = [];
    const sampleRate = 44100;
    let context, ready = false, disposed = false, nextTime = 0, pending = [], pendingFrames = 0;
    let native = null, framesReceived = 0, nonSilentFrames = 0, peak = 0, scheduledBuffers = 0, underruns = 0;
    const nodes = new Set();
    let silent = null, silentUrl = null;
    function session() {
        try { if (navigator.audioSession && navigator.audioSession.type !== 'playback') navigator.audioSession.type = 'playback'; } catch (error) { record(error); }
    }
    function silentSource() {
        if (silentUrl) return silentUrl;
        const rate = 8000, frames = 4000, bytes = new ArrayBuffer(44 + frames * 2), view = new DataView(bytes);
        const text = (offset, value) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
        text(0, 'RIFF'); view.setUint32(4, 36 + frames * 2, true); text(8, 'WAVE'); text(12, 'fmt ');
        view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
        view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
        text(36, 'data'); view.setUint32(40, frames * 2, true);
        for (let i = 0; i < frames; i++) view.setInt16(44 + i * 2, i % 2 ? 1 : -1, true);
        silentUrl = URL.createObjectURL(new Blob([bytes], {type:'audio/wav'}));
        return silentUrl;
    }
    function keepMediaChannel() {
        session();
        try {
            if (!silent) {
                silent = document.createElement('audio');
                silent.setAttribute('x-webkit-airplay', 'deny');
                silent.setAttribute('playsinline', '');
                silent.preload = 'auto';
                silent.loop = true;
                silent.src = silentSource();
            }
            if (silent.paused) {
                const result = silent.play();
                if (result && result.catch) result.catch(() => {});
            }
        } catch (error) { record(error); }
    }
    function releaseMediaChannel() {
        try { if (silent) { silent.pause(); silent.removeAttribute('src'); silent.load(); silent = null; } } catch {}
        if (silentUrl) { try { URL.revokeObjectURL(silentUrl); } catch {} silentUrl = null; }
    }
    const blocked = () => context && (context.state === 'suspended' || context.state === 'interrupted');
    function record(error) {
        const message = String(error?.message || error);
        if (!errors.includes(message)) { errors.push(message); console.warn('[TF audio]', message); }
    }
    function update() {
        if (ready && blocked()) {
            if (!retry) retry = setInterval(() => { if (disposed || !blocked()) { clearInterval(retry); retry = 0; } else { try { Promise.resolve(context.resume()).then(update, () => {}); } catch {} } }, 500);
        } else if (retry) { clearInterval(retry); retry = 0; }
    }
    function clearPending() {
        pending = [];
        pendingFrames = 0;
        nextTime = 0;
        for (const source of nodes) { try { source.stop(); } catch {} }
        nodes.clear();
    }
    function prepare() {
        if (context || disposed) return;
        session();
        try {
            if (!Audio) throw new Error('Web Audio is not supported by this browser.');
            context = new Audio();
            context.addEventListener('statechange', () => {
                if (context.state !== 'running') clearPending();
                update();
            });
        } catch (error) { record(error); }
        update();
    }
    function unlock() {
        keepMediaChannel();
        prepare();
        if (!blocked()) return;
        try { Promise.resolve(context.resume()).then(update, record); }
        catch (error) { record(error); }
    }
    function push(samples, frames) {
        if (disposed || !Number.isInteger(frames) || frames < 1 || frames > 4096 || samples.length !== frames * 2) return;
        framesReceived += frames;
        let chunkPeak = 0;
        for (let i = 0; i < samples.length; i++) chunkPeak = Math.max(chunkPeak, Math.abs(samples[i]));
        peak = Math.max(peak, chunkPeak);
        if (chunkPeak) nonSilentFrames += frames;
        if (!context || context.state !== 'running') return;
        pending.push(new Int16Array(samples));
        pendingFrames += frames;
        if (pendingFrames < 1323) return;
        const chunks = pending;
        const length = pendingFrames;
        pending = [];
        pendingFrames = 0;
        try {
            const now = context.currentTime;
            if (nextTime > now + 0.25) return;
            if (!nextTime || nextTime < now + 0.005) {
                if (nextTime) underruns++;
                nextTime = now + 0.065;
            }
            const buffer = context.createBuffer(2, length, sampleRate);
            const left = buffer.getChannelData(0);
            const right = buffer.getChannelData(1);
            let offset = 0;
            for (const chunk of chunks) {
                for (let i = 0; i < chunk.length; i += 2) {
                    left[offset] = chunk[i] / 32768;
                    right[offset] = chunk[i + 1] / 32768;
                    offset++;
                }
            }
            const source = context.createBufferSource();
            source.buffer = buffer;
            source.connect(context.destination);
            source.onended = () => { nodes.delete(source); source.disconnect(); };
            nodes.add(source);
            try { source.start(nextTime); }
            catch (error) { nodes.delete(source); source.disconnect(); throw error; }
            nextTime += length / sampleRate;
            scheduledBuffers++;
        } catch (error) { record(error); }
    }
    function stop() {
        disposed = true;
        clearPending();
        releaseMediaChannel();
        if (context && context.state !== 'closed') context.close().catch(record);
    }
    for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'mousedown', 'click', 'keydown']) {
        document.addEventListener(type, event => { if (event.isTrusted && !disposed) unlock(); }, {capture:true, passive:true});
    }
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || disposed) return;
        session();
        if (silent && silent.paused) { try { const result = silent.play(); if (result && result.catch) result.catch(() => {}); } catch {} }
        if (blocked()) { try { Promise.resolve(context.resume()).then(update, () => {}); } catch {} }
    });
    window.addEventListener('pagehide', stop);
    window.TFAudio = {
        prepare, push, stop, record,
        report(value) { native = value; },
        ready() { ready = true; prepare(); unlock(); update(); },
        status() {
            return {backend:'RSDK PCM / Web Audio', audioSession:navigator.audioSession ? navigator.audioSession.type : null, silentTag:silent ? !silent.paused : false, context:context?.state || 'unavailable', deviceSampleRate:context?.sampleRate || null, mixerSampleRate:sampleRate, framesReceived, nonSilentFrames, peak, scheduledBuffers, underruns, native, errors:[...errors], userAgent:navigator.userAgent};
        }
    };
    document.addEventListener('keydown', event => {
        if (event.code !== 'F8') return;
        event.preventDefault();
        const status = window.TFAudio.status();
        console.log('[TF audio diagnostic]', status);
        const url = URL.createObjectURL(new Blob([JSON.stringify(status, null, 2)], {type:'application/json'}));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'TeamForever-audio-report.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
})();
