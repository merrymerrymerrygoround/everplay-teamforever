if (typeof window === 'undefined') {
    const CACHE = 'everplay-2.0.6';
    const ASSETS = [
        './',
        'engine.html?v=2.0.3',
        'installer-worker.js?v=2.0.3',
        '7zz.es6.js',
        '7zz.wasm',
        'GillSansMedium.otf',
        'Home.png',
        'Icon-S1F.webp',
        'Icon-S2A.webp',
        'PenumbraSansStd-Bold.otf',
        'PenumbraSansStd-Regular.otf',
        'RSDKv4Plus.js',
        'RSDKv4Plus.wasm',
        'S1F-1.png',
        'S1F-2.png',
        'S1F_Logo.png',
        'S2A-1.png',
        'S2A-2.png',
        'S2A_Logo.png',
        'TeamForeverLogo.png',
        'ZeroesOne.ttf',
        'app_v=2.0.3.js',
        'apple-touch-icon.png',
        'arial-black.ttf',
        'coi-serviceworker.js',
        'config_v=2.0.3.js',
        'crawl_v=2.0.3.js',
        'engine-audio.js',
        'engine-launch_v=2.0.3.js',
        'engine-player.js',
        'engine.css',
        'engine.html',
        'favicon.ico',
        'index.html',
        'installer-worker.js',
        'pako.min.js',
        's1f-00.webp',
        's1f-01.webp',
        's1f-02.webp',
        's1f-03.webp',
        's1f-04.webp',
        's1f-05.webp',
        's1f-06.webp',
        's1f-07.webp',
        's1f-08.webp',
        's1f-09.webp',
        's1f-10.webp',
        's1f-11.webp',
        's2a-00.webp',
        's2a-01.webp',
        's2a-02.webp',
        's2a-03.webp',
        's2a-04.webp',
        's2a-05.webp',
        's2a-06.webp',
        's2a-07.webp',
        's2a-08.webp',
        's2a-09.webp',
        's2a-10.webp',
        'save-manager_v=2.0.3.js',
        'setup-apk-icon.svg',
        'setup-installer-icon.svg',
        'site-icon-192.png',
        'site.webmanifest',
        'style_v=2.0.3.css'
    ];
    let warmed = false;
    const isolate = response => {
        if (!response || response.status === 0) return response;
        const headers = new Headers(response.headers);
        headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
        headers.set('Cross-Origin-Opener-Policy', 'same-origin');
        if (/text\/html/i.test(headers.get('Content-Type') || '')) headers.set('Cache-Control', 'no-store');
        return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
    };
    const serve = async request => {
        const cache = await caches.open(CACHE);
        const head = request.method === 'HEAD';
        const cached = await cache.match(request.url, {ignoreSearch: request.mode === 'navigate'});
        if (cached && !head && /[?_]v=/.test(request.url)) return isolate(cached);
        const fetchFresh = async () => {
            const response = await fetch(request);
            if (!head && response.status === 200) cache.put(request.url, response.clone());
            return response;
        };
        try {
            const response = cached ? await Promise.race([fetchFresh(), new Promise((_, reject) => setTimeout(reject, 4000))]) : await fetchFresh();
            return isolate(response);
        } catch (error) {
            if (!cached) throw error;
            return isolate(head ? new Response(null, {status: cached.status, statusText: cached.statusText, headers: cached.headers}) : cached);
        }
    };
    const warm = async () => {
        if (warmed) return;
        warmed = true;
        const cache = await caches.open(CACHE);
        await Promise.allSettled(ASSETS.map(async path => {
            const url = new URL(path, self.registration.scope).href;
            if (!await cache.match(url)) await cache.add(url);
        }));
    };
    self.addEventListener('install', () => self.skipWaiting());
    self.addEventListener('activate', event => event.waitUntil(
        caches.keys()
            .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
            .then(() => self.clients.claim())
    ));
    self.addEventListener('fetch', event => {
        const request = event.request;
        if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return;
        if (request.mode === 'navigate') event.waitUntil(warm());
        const local = new URL(request.url).origin === location.origin && (request.method === 'GET' || request.method === 'HEAD');
        event.respondWith((local ? serve(request) : fetch(request).then(isolate)).catch(error => { console.error(error); return Response.error(); }));
    });
} else {
    (() => {
        if (window.crossOriginIsolated || window.top !== window) return;
        if (!window.isSecureContext || !('serviceWorker' in navigator)) return;
        const key = 'coi-reloaded';
        const reloadOnce = () => {
            try { if (sessionStorage.getItem(key)) return; sessionStorage.setItem(key, '1'); } catch {}
            location.reload();
        };
        navigator.serviceWorker.register(document.currentScript.src).then(registration => {
            registration.addEventListener('updatefound', reloadOnce);
            if (registration.active && !navigator.serviceWorker.controller) reloadOnce();
        }).catch(error => console.warn('Cross-origin isolation helper failed:', error));
    })();
}
