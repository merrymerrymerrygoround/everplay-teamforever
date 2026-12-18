(() => {
    const host = document.querySelector('#engine-host');
    let frame = null;

    const fadeOut = done => {
        const veil = document.createElement('div');
        veil.style.cssText = 'position:fixed;inset:0;z-index:2147483646;background:#000;opacity:0;pointer-events:all;transition:opacity 260ms linear';
        document.body.appendChild(veil);
        requestAnimationFrame(() => requestAnimationFrame(() => { veil.style.opacity = '1'; }));
        setTimeout(done, 300);
    };

    const reload = id => {
        try { sessionStorage.setItem('tf-resume', id); } catch {}
        const next = new URL(location.href);
        next.hash = '';
        location.replace(next.href);
    };

    window.addEventListener('pagehide', () => {
        try { frame?.contentWindow?.tfRelease?.(); } catch {}
    });
    window.addEventListener('pageshow', event => {
        if (event.persisted) location.replace(location.pathname + location.search);
    });

    let noticed = false;
    const showMemoryNotice = () => {
        if (noticed) return;
        noticed = true;
        const style = document.createElement('style');
        style.textContent = `
            #memory-notice{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.9)}
            #memory-notice .box{width:min(94vw,560px);max-height:100%;overflow:auto;background:#fff;color:#000;border:10px solid #000;box-shadow:12px 10px 0 #f5c400;padding:clamp(16px,3vh,30px) clamp(16px,3vw,32px);text-align:center;display:flex;flex-direction:column;gap:clamp(10px,1.8vh,18px)}
            #memory-notice h2{margin:0;font-family:'arial-black',Arial,sans-serif;font-size:clamp(20px,3vw,30px);text-transform:uppercase;text-decoration:underline;text-underline-offset:5px;line-height:1.15}
            #memory-notice p{margin:0;font-family:'GillSansMedium',Arial,sans-serif;font-size:clamp(15px,1.8vw,19px);line-height:1.45}
        `;
        const overlay = document.createElement('div');
        overlay.id = 'memory-notice';
        overlay.setAttribute('role', 'alertdialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-labelledby', 'memory-notice-title');
        overlay.tabIndex = -1;
        const box = document.createElement('div');
        box.className = 'box';
        const title = document.createElement('h2');
        title.id = 'memory-notice-title';
        title.textContent = 'Out of memory';
        const first = document.createElement('p');
        first.textContent = 'Your device ran out of memory while starting the game. It cannot be released until the app is closed.';
        const second = document.createElement('p');
        second.textContent = 'Fully close this app from the app switcher, then open it again to play.';
        box.append(title, first, second);
        overlay.append(box);
        for (const target of [document.querySelector('#launcher'), document.querySelector('#site-header')]) if (target) target.inert = true;
        for (const type of ['keydown', 'keyup', 'keypress']) {
            document.addEventListener(type, event => { event.preventDefault(); event.stopImmediatePropagation(); }, true);
        }
        document.head.append(style);
        document.body.append(overlay);
        overlay.focus();
    };

    window.launchPrepared = async (data, signal, progress) => {
        try { return await launchOnce(data, signal, progress); }
        catch (error) {
            if (error?.name !== 'AbortError' && /memory|allocat/i.test(error?.message || '')) showMemoryNotice();
            throw error;
        }
    };

    const launchOnce = async (data, signal, progress) => {
        const url = new URL('RSDKv4Plus.wasm', location.href);
        const check = await fetch(url, {method:'HEAD', signal, cache:'no-store'});
        if (!check.ok || !/application\/wasm/i.test(check.headers.get('Content-Type') || '')) throw new Error('The game engine is currently unavailable. Please try again later.');
        const js = await fetch('RSDKv4Plus.js', {method:'HEAD', signal, cache:'no-store'});
        if (!js.ok) throw new Error('The game engine is currently unavailable. Please try again later.');

        host.replaceChildren();
        frame = null;

        return new Promise((resolve, reject) => {
            let ready = false;
            let finished = false;
            let loads = 0;
            let watchdog = 0;
            let leaving = false;
            const child = document.createElement('iframe');
            frame = child;
            child.title = 'Game';
            child.allow = 'autoplay; fullscreen; gamepad';

            const remove = () => {
                finished = true;
                clearTimeout(timeout);
                clearInterval(watchdog);
                window.removeEventListener('message', message);
                signal.removeEventListener('abort', abort);
                try { child.contentWindow.tfRelease?.(); } catch {}
                try { child.src = 'about:blank'; } catch {}
                child.remove();
                if (host.contains(child)) host.replaceChildren();
                if (frame === child) frame = null;
            };
            const abort = () => { remove(); reject(new DOMException('Cancelled', 'AbortError')); };
            const leave = () => {
                leaving = true;
                clearInterval(watchdog);
                try { child.contentWindow.tfRelease?.(); } catch {}
                fadeOut(() => { remove(); reload(data.id); });
            };
            const fail = detail => {
                if (finished || leaving) return;
                if (!ready) { remove(); reject(new Error(detail)); }
                else leave();
            };
            const exit = () => {
                if (finished || leaving) return;
                if (ready) { leave(); return; }
                remove();
                reject(new Error('The game closed before it finished loading.'));
                window.crawl.close();
            };
            const message = event => {
                if (event.origin !== location.origin || event.source !== child.contentWindow || event.data?.source !== 'tf-engine') return;
                const {type, detail} = event.data;
                if (type === 'stage' && !ready) progress(detail);
                if (type === 'ready' && !ready) {
                    ready = true;
                    clearTimeout(timeout);
                    show('player');
                    child.contentWindow.focus();
                    watchdog = setInterval(() => {
                        let gone = !child.isConnected || !child.contentWindow;
                        if (!gone) { try { gone = !/engine\.html/i.test(child.contentWindow.location.pathname); } catch {} }
                        if (gone) exit();
                    }, 750);
                    resolve();
                }
                if (type === 'error') fail(detail);
                if (type === 'exit') exit();
            };
            child.addEventListener('load', () => {
                loads++;
                if (ready && loads > 1) exit();
            });
            const timeout = setTimeout(() => fail('The game took too long to start. Please try again.'), 120000);
            window.addEventListener('message', message);
            signal.addEventListener('abort', abort, {once:true});
            if (signal.aborted) { abort(); return; }
            child.src = 'engine.html?v=2.0.3';
            host.replaceChildren(child);
        });
    };
})();
