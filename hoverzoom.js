// Calcium image zoom (built-in, Imagus-like). When enabled the main process injects it into every page in isolated world 1014.
// Hovering briefly over an image or image link opens the large version on the wider side of the cursor.
// Closes on Esc, click, scroll or when the mouse leaves.
// Z: pins the image to the screen (like Imagus): fit to screen in the center, wheel zooms toward the cursor point,
// drag pans, double-click toggles 100% / fit. Z, Esc or clicking empty space closes. When disabled (setting) all listeners are removed; no leaks.
(() => {
  const KEY = Symbol.for('calcium.zoom');
  if (window[KEY]) { window[KEY].on(); return; }

  const IMG_EXT = /\.(jpe?g|png|gif|webp|avif|bmp|svg)(?:[?#]|$)/i;
  const VID_EXT = /\.(mp4|webm|gifv)(?:[?#]|$)/i;
  const DELAY = 220, PAD = 12;
  let useBackgrounds = true;
  let enabled = true, holdingControl = false, pointerInside = false;
  const shouldPreview = () => (!enabled && pinned) || enabled !== holdingControl;

  // Large image URL from a thumbnail (common sites); null if unknown
  function upgrade(src) {
    let u;
    try { u = new URL(src, location.href); } catch { return null; }
    const h = u.hostname;
    // YouTube channel avatars are size-limited without a file extension.
    if (/(^|\.)(yt3\.ggpht\.com|yt3\.googleusercontent\.com)$/.test(h) && /=s\d+(?=[-/?#]|$)/.test(u.pathname)) {
      u.pathname = u.pathname.replace(/=s\d+(?=[-/?#]|$)/, '=s800');
      return u.href;
    }
    if (/(^|\.)wikimedia\.org$/.test(h) && u.pathname.includes('/thumb/')) {
      // Thumbnails come from thumb.wikimedia.org or upload.wikimedia.org; the original is always on upload
      return 'https://upload.wikimedia.org' + u.pathname.replace('/thumb/', '/').replace(/\/[^/]+$/, '');
    }
    if (/(^|\.)(steamstatic\.com|steamusercontent\.com|steamcommunity\.com|akamaihd\.net)$/.test(h) && (/\/(steam\/apps|store_item_assets|ugc|avatars)\//.test(u.pathname) || h.startsWith('avatars.'))) {
      u.search = '';
      u.pathname = u.pathname.replace(/\.resizedimage[^/]*$/i, '').replace(/_(medium|full)(?=\.[^.]+$)/, '_full');
      return u.href;
    }
    if (h === 'pbs.twimg.com' && u.pathname.startsWith('/media/')) { u.searchParams.set('name', 'orig'); return u.href; }
    if (h === 'preview.redd.it' || h === 'external-preview.redd.it') {
      if (h === 'preview.redd.it') return 'https://i.redd.it' + u.pathname.replace(/^\/[^/]*-(?=[^/-]+\.\w+$)/, '/');
      return null;
    }
    if (h === 'i.ytimg.com' && /\/(default|mqdefault|hqdefault|sddefault|hq720)\.(jpg|webp)$/.test(u.pathname)) {
      return u.origin + u.pathname.replace(/\/[^/]+$/, '/maxresdefault.jpg');
    }
    if (/(^|\.)media-amazon\.com$|images-amazon\.com$/.test(h) && /\._[^/]*_\./.test(u.pathname)) {
      return u.origin + u.pathname.replace(/\._[^/]*_\./, '.');
    }
    if (h === 'i.imgur.com' && /[sbtmlh]\.(jpe?g|png|webp)$/.test(u.pathname) && /\/\w{7}[sbtmlh]\./.test(u.pathname)) {
      return u.origin + u.pathname.replace(/(\/\w{7})[sbtmlh]\./, '$1.');
    }
    return null;
  }
  // Largest candidate in srcset
  function bestSrcset(img) {
    const set = img.getAttribute('srcset') || (img.parentElement && img.parentElement.tagName === 'PICTURE'
      ? [...img.parentElement.querySelectorAll('source[srcset]')].map((x) => x.getAttribute('srcset')).join(',') : '');
    let best = null, bw = 0;
    for (const part of set.split(/,\s*/)) {
      const [url, d] = part.trim().split(/\s+/);
      const w = d ? parseFloat(d) * (/x$/.test(d) ? 1000 : 1) : 1;
      if (url && w > bw) { bw = w; best = url; }
    }
    return best ? new URL(best, location.href).href : null;
  }
  // Does a link really point to an image/video file? (not pages like Wikipedia's "File:Cat.jpg")
  function mediaLink(href) {
    let u;
    try { u = new URL(href); } catch { return null; }
    if (!/^https?:$/.test(u.protocol) || /\/[^/]*:[^/]*$/.test(u.pathname)) return null;   // "Dosya:..." / "File:..." pages
    if (VID_EXT.test(u.pathname)) return { url: u.href.replace(/\.gifv(?=[?#]|$)/i, '.mp4'), video: true, sure: true };
    if (IMG_EXT.test(u.pathname)) return { url: upgrade(u.href) || u.href, sure: true };
    return null;
  }
  // Descend through wrappers (including open shadow roots) at the cursor only.
  // Do not select unrelated thumbnails elsewhere in a large container.
  function imageAt(el, x, y) {
    const stack = [el];
    let remaining = 512;
    while (stack.length && remaining-- > 0) {
      const node = stack.pop();
      if (!node || node.nodeType !== 1) continue;
      const r = node.getBoundingClientRect();
      const hit = x >= r.left && x < r.right && y >= r.top && y < r.bottom;
      if (node.tagName === 'IMG' && hit && r.width >= 24 && r.height >= 24 && getComputedStyle(node).visibility !== 'hidden') return node;
      // Wrappers can have zero-sized boxes or overflow-visible children.
      const children = node.tagName === 'SLOT' ? node.assignedElements({ flatten: true }) : [];
      stack.push(...(children.length ? children : (node.shadowRoot || node).children));
    }
    return null;
  }
  // Media candidates to show for an element, best first: { url, video, sure, next }
  // "sure": known to be large. If a candidate fails to load, the next one is tried.
  function pick(el) {
    if (!el || el.nodeType !== 1) return null;
    const img = el.tagName === 'IMG' ? el : null;
    const video = el.tagName === 'VIDEO' ? el : null;
    const list = [], seen = new Set();
    const small = el.getBoundingClientRect();
    if (small.width < 24 || small.height < 24) return null;
    const add = (src, sure = false, moving = false) => {
      if (!src) return;
      let url; try { url = new URL(src, location.href); } catch { return; }
      if (!/^(https?:|blob:|data:)$/.test(url.protocol) || seen.has(url.href)) return;
      if (/\.gifv$/i.test(url.pathname)) { url.pathname=url.pathname.replace(/\.gifv$/i,'.mp4'); moving=true; }
      seen.add(url.href);
      list.push({url:url.href,sure:sure || /\.gif$/i.test(url.pathname),video:moving,small});
    };
    const link = el.closest('a[href]');
    const linked = link && mediaLink(link.href);
    if (linked) add(linked.url, true, linked.video);
    // Explicit originals and animated sources precede static thumbnails.
    for (const name of ['data-original','data-full','data-full-src','data-large','data-gif','data-src']) {
      const src = el.getAttribute(name);
      if (src) add(upgrade(src) || src, false, VID_EXT.test(src));
    }
    if (img) {
      const src = img.currentSrc || img.src;
      const up = src && upgrade(src);
      if (up && up !== src) add(up,true);
      try { add(bestSrcset(img)); } catch {}
      add(src, /\.gif(?:[?#]|$)/i.test(src || ''));
    } else if (video) {
      // Only looping/muted animation previews; leave normal players alone.
      if (video.loop && video.muted && !video.controls) add(video.currentSrc || video.src, true, true);
    } else if (useBackgrounds) {
      const bg = getComputedStyle(el).backgroundImage;
      for (const match of bg.matchAll(/url\(["']?(.*?)["']?\)/g)) add(upgrade(match[1]) || match[1]);
    }
    for (let i=0;i<list.length-1;i++) list[i].next=list[i+1];
    return list[0] || null;
  }

  function resolveAt(source, x, y) {
    const visited = new Set();
    const hits = document.elementsFromPoint(x,y).slice(0,16);
    const test = el => {
      if (!el || el === host || visited.has(el) || el.nodeType !== 1) return null;
      visited.add(el);
      const r=el.getBoundingClientRect();
      if (x<r.left || x>=r.right || y<r.top || y>=r.bottom || getComputedStyle(el).visibility==='hidden') return null;
      if (el.shadowRoot) {
        for (const child of el.shadowRoot.elementsFromPoint?.(x,y) || []) {
          const found=test(child); if(found) return found;
        }
      }
      const candidate=pick(el);
      return candidate ? {owner:el,candidate} : null;
    };
    for (const hit of [source,...hits]) {
      const found=test(hit); if(found) return found;
      // Do not look through an unrelated modal at background content.
      if (hit.closest?.('dialog[open],[aria-modal="true"]')) return null;
    }
    for(let node=source?.parentElement,depth=0;node && depth<4;node=node.parentElement,depth++) {
      if(node===document.body || node===document.documentElement) break;
      const image=imageAt(node,x,y);
      const found=test(image); if(found) return found;
    }
    return null;
  }

  function youtubePlaybackAt(el, x, y) {
    if (!/(^|\.)youtube\.com$/.test(location.hostname)) return false;
    const selector='#movie_player,#shorts-player,ytd-player#ytd-player,ytd-reel-video-renderer #player';
    if (el?.closest?.(selector)) return true;
    return [...document.querySelectorAll(selector)].some(player=>{
      const r=player.getBoundingClientRect();
      return r.width>0&&r.height>0&&x>=r.left&&x<r.right&&y>=r.top&&y<r.bottom;
    });
  }
  // YouTube replaces/covers the image with a video preview on hover. Resolve
  // the stable watch link instead of following the changing preview subtree.
  function youtubeThumbnail(el, x, y) {
    if (!/(^|\.)youtube\.com$/.test(location.hostname)) return null;
    if (youtubePlaybackAt(el,x,y)) return null;
    let node = el;
    for (let depth=0; node && depth<7; depth++, node=node.parentElement) {
      if(node===document.body||node===document.documentElement)break;
      const links=node.matches('a[href]')?[node]:node.querySelectorAll('a[href*="/watch?"],a[href*="/shorts/"]');
      for(const link of links){
        const r=link.getBoundingClientRect();
        if(x<r.left||x>=r.right||y<r.top||y>=r.bottom||r.width<80||r.height<45)continue;
        let url;try{url=new URL(link.href,location.href);}catch{continue;}
        if(!/(^|\.)youtube\.com$/.test(url.hostname))continue;
        const id=url.pathname==='/watch'?url.searchParams.get('v'):url.pathname.match(/^\/shorts\/([^/]+)/)?.[1];
        if(!/^[\w-]{11}$/.test(id||''))continue;
        const owner=link.closest('ytd-rich-item-renderer,ytd-video-renderer,ytd-compact-video-renderer,ytd-grid-video-renderer,yt-lockup-view-model')||node;
        return {owner, candidate:{url:'https://i.ytimg.com/vi/'+id+'/maxresdefault.jpg',sure:true,next:{url:'https://i.ytimg.com/vi/'+id+'/hqdefault.jpg',sure:true}}};
      }
    }
    return null;
  }

  // ---- Display layer (closed shadow root: site styles don't leak in)
  const host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;display:none';
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement("style");
  style.textContent = `
    .box { position:fixed; background:#fff; border-radius:4px; box-shadow:0 4px 18px rgba(0,0,0,.45); overflow:hidden; display:none; }
    .box img, .box video { display:block; width:100%; height:100%; object-fit:contain; }
    .spin { position:fixed; width:18px; height:18px; border-radius:50%; border:3px solid rgba(255,255,255,.35); border-top-color:#fff;
      box-shadow:0 0 0 1px rgba(0,0,0,.35); animation:r .8s linear infinite; display:none; }
    @keyframes r { to { transform:rotate(360deg); } }
    @media (prefers-color-scheme: dark) { .box { background:#202124; } }
    .bd { position:fixed; inset:0; background:rgba(0,0,0,.72); display:none; cursor:zoom-out; }
    :host(.pin) .box { border-radius:0; box-shadow:0 6px 32px rgba(0,0,0,.6); cursor:grab; background:transparent; }
    :host(.pin) .box.drag { cursor:grabbing; }
    :host(.pin) .box img, :host(.pin) .box video { object-fit:fill; user-select:none; -webkit-user-drag:none; }
    .pct { position:fixed; right:16px; bottom:16px; padding:4px 10px; border-radius:12px; background:rgba(0,0,0,.75); color:#fff;
      font:600 13px "Segoe UI", system-ui, sans-serif; display:none; pointer-events:none; }
  `;
  root.append(style);
  const [bd,box,spin,pct] = ['bd','box','spin','pct'].map(name => {
    const node = document.createElement('div');
    node.className = name;
    root.append(node);
    return node;
  });

  let target = null, timer = 0, media = null, mx = 0, my = 0, active = false, frame = 0, sourceKey = null, lastResolve = 0;
  // Pinned (Z) view: scale and on-screen position of the image's top-left corner
  let pinned = false, wantPin = false, sc = 1, fit = 1, bx = 0, by = 0, drag = null, pctTimer = 0;

  function place() {
    if (!media || pinned) return;
    const nw = media.naturalWidth || media.videoWidth, nh = media.naturalHeight || media.videoHeight;
    if (!nw || !nh) return;
    const vw = document.documentElement.clientWidth || innerWidth, vh = innerHeight;
    // Fit the image on whichever side of the cursor has more room
    const left = mx - PAD * 2, right = vw - mx - PAD * 2;
    const side = right >= left ? 'r' : 'l';
    const room = Math.max(left, right);
    const s = Math.min(1, room / nw, (vh - PAD * 2) / nh);
    const w = Math.max(1, Math.round(nw * s)), h = Math.max(1, Math.round(nh * s));
    const x = side === 'r' ? mx + PAD * 2 : mx - PAD * 2 - w;
    const y = Math.min(Math.max(PAD, my - h / 2), vh - h - PAD);
    Object.assign(box.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px', display: 'block' });
    spin.style.display = 'none';
  }
  function hide() {
    if (media) window.calciumZoomVisible?.(false);
    if (pinned) unpinUi();
    wantPin = false;
    sourceKey = null;
    cancelAnimationFrame(frame); frame = 0;
    clearTimeout(timer); timer = 0; target = null;
    if (media) { media.onload = media.onerror = media.onloadedmetadata = null; if (media.pause) media.pause(); media.removeAttribute('src'); media = null; }
    box.replaceChildren(); box.style.display = 'none'; spin.style.display = 'none'; host.style.display = 'none';
  }
  function show(p) {
    if (!host.isConnected) document.documentElement.appendChild(host);
    host.style.display = 'block';
    Object.assign(spin.style, { left: (mx + 14) + 'px', top: (my + 14) + 'px', display: 'block' });
    const m = document.createElement(p.video ? 'video' : 'img');
    media = m;
    const ready = () => {
      if (media !== m) return;
      const nw = m.naturalWidth || m.videoWidth;
      if (p.next && /^https:\/\/i\.ytimg\.com\/.*\/maxresdefault\.jpg$/.test(p.url) && nw <= 120) { m.onload=null;media=null;show(p.next);return; }
      // Don't bother zooming an image that's already that size
      if (!p.sure && p.small && nw <= p.small.width * 1.25 && (m.naturalHeight || m.videoHeight) <= p.small.height * 1.25) {
        if (p.next) { m.onload=null; media=null; show(p.next); } else hide();
        return;
      }
      box.replaceChildren(m); place();
      window.calciumZoomVisible?.(true);
      if (wantPin) pin();
    };
    m.onerror = () => {
      if (media !== m) return;
      if (p.next) { m.onerror = null; media = null; show(p.next); } else hide();
    };
    if (p.video) { m.muted = true; m.loop = true; m.autoplay = true; m.playsInline = true; m.onloadedmetadata = ready; }
    else { m.decoding = 'async'; m.onload = ready; }
    m.referrerPolicy = 'no-referrer-when-downgrade';
    m.src = p.url;
  }

  // ---- Z: pin and zoom
  const dims = () => [media.naturalWidth || media.videoWidth, media.naturalHeight || media.videoHeight];
  function draw() {
    const [nw, nh] = dims();
    Object.assign(box.style, { left: bx + 'px', top: by + 'px', width: Math.round(nw * sc) + 'px', height: Math.round(nh * sc) + 'px', display: 'block' });
  }
  function showPct() {
    pct.textContent = '%' + Math.round(sc * 100);
    pct.style.display = 'block';
    clearTimeout(pctTimer); pctTimer = setTimeout(() => { pct.style.display = 'none'; }, 900);
  }
  function fitCenter() {
    const [nw, nh] = dims();
    const vw = document.documentElement.clientWidth || innerWidth, vh = innerHeight;
    fit = Math.min(1, (vw - 40) / nw, (vh - 40) / nh);
    sc = fit;
    bx = (vw - nw * sc) / 2; by = (vh - nh * sc) / 2;
    draw();
  }
  function pin() {
    if (!media || box.style.display !== 'block') { wantPin = true; return; }   // image still loading: pin when it arrives
    wantPin = false; pinned = true;
    host.classList.add('pin');
    host.style.pointerEvents = 'auto';
    bd.style.display = 'block';
    if (media.play) { media.controls = true; media.muted = false; }
    fitCenter(); showPct();
  }
  function unpinUi() {
    pinned = false; drag = null;
    host.classList.remove('pin');
    host.style.pointerEvents = 'none';
    bd.style.display = 'none'; pct.style.display = 'none';
  }
  // Wheel: rescale keeping the point under the cursor fixed
  host.addEventListener('wheel', (e) => {
    if (!pinned) return;
    e.preventDefault(); e.stopPropagation();
    const [nw, nh] = dims();
    const f = Math.pow(1.0015, -e.deltaY);
    const min = Math.min(fit, 1) * 0.2, max = Math.max(8, fit * 8);
    const ns = Math.min(max, Math.max(min, sc * f));
    const ix = (e.clientX - bx) / sc, iy = (e.clientY - by) / sc;
    sc = ns; bx = e.clientX - ix * sc; by = e.clientY - iy * sc;
    draw(); showPct();
  }, { passive: false });
  box.addEventListener('mousedown', (e) => {
    if (!pinned || e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    drag = { x: e.clientX, y: e.clientY, bx, by, moved: false };
    box.classList.add('drag');
  });
  host.addEventListener('mousemove', (e) => {
    if (!pinned || !drag) return;
    bx = drag.bx + e.clientX - drag.x; by = drag.by + e.clientY - drag.y;
    if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 3) drag.moved = true;
    draw();
  });
  host.addEventListener('mouseup', () => { if (drag) { box.classList.remove('drag'); setTimeout(() => { drag = null; }, 0); } });
  box.addEventListener('dblclick', (e) => {
    if (!pinned) return;
    e.preventDefault();
    const [nw, nh] = dims();
    const ix = (e.clientX - bx) / sc, iy = (e.clientY - by) / sc;
    if (Math.abs(sc - 1) < 0.01) { fitCenter(); } else { sc = 1; bx = e.clientX - ix; by = e.clientY - iy; draw(); }
    showPct();
  });
  bd.addEventListener('mousedown', (e) => { if (pinned && e.button === 0) { e.stopPropagation(); hide(); } });

  const onOver = (e) => {
    pointerInside=true;
    mx=e.clientX;my=e.clientY;
    if(e.ctrlKey!==undefined)holdingControl=!!e.ctrlKey;
    if (!shouldPreview()) { if(target||pinned)hide(); return; }
    if (pinned) return;
    const source = e.composedPath()[0] || e.target;
    if(source===host)return;
    if(youtubePlaybackAt(source,e.clientX,e.clientY)){hide();return;}
    const resolved = youtubeThumbnail(source,e.clientX,e.clientY) || resolveAt(source,e.clientX,e.clientY);
    const el = resolved?.owner;
    const p = resolved?.candidate;
    if (!p) { if (target && !(target.contains && target.contains(source))) hide(); return; }
    if (sourceKey === p.url) { target=el; return; }
    hide();
    sourceKey=p.url;
    target = el; mx = e.clientX; my = e.clientY;
    timer = setTimeout(() => { timer = 0; if (sourceKey === p.url) show(p); }, DELAY);
  };
  const onMove = (e) => {
    pointerInside=true;
    holdingControl=!!e.ctrlKey;
    mx=e.clientX; my=e.clientY;
    if (!shouldPreview()) { if(target||pinned)hide(); return; }
    if (frame || pinned) return;
    const source=e.composedPath()[0] || e.target;
    frame=requestAnimationFrame(now => {
      frame=0;
      if(!shouldPreview())return;
      if(youtubePlaybackAt(source,mx,my)){hide();return;}
      const bounds=target?.getBoundingClientRect();
      if (!bounds || mx<bounds.left || mx>=bounds.right || my<bounds.top || my>=bounds.bottom) {
        if (now-lastResolve<75) return;
        lastResolve=now;
        onOver({composedPath:()=>[source],target:source,clientX:mx,clientY:my});
      }
      if(target && media && box.style.display==='block') place();
    });
  };
  const onOut = (e) => {
    if(!e.relatedTarget){
      pointerInside=!!document.elementFromPoint(e.clientX,e.clientY);
    }
    if (pinned || !target || (e.relatedTarget && target.contains(e.relatedTarget))) return;
    // Removing a preview node can report a null relatedTarget even though the
    // pointer is still over the same card.
    if (!e.relatedTarget && target.contains(document.elementFromPoint(e.clientX,e.clientY))) return;
    if (e.relatedTarget) {
      const next=resolveAt(e.relatedTarget,e.clientX,e.clientY);
      if(next?.candidate.url===sourceKey){target=next.owner;return;}
    }
    hide();
  };
  const typing = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  const onControl = (e) => {
    if(e.key!=='Control'||holdingControl===e.ctrlKey)return;
    holdingControl=e.ctrlKey;
    if (!enabled && pinned) return;
    if(!shouldPreview()){hide();return;}
    const source=pointerInside&&document.elementFromPoint(mx,my);
    if(source)onOver({composedPath:()=>[source],target:source,clientX:mx,clientY:my,ctrlKey:holdingControl});
  };
  const onKey = (e) => {
    if (e.key === 'Control') { onControl(e); return; }
    if (e.key === 'Escape') { if (media || pinned) { hide(); if (pinned) e.stopPropagation(); } return; }
    const zoomShortcut = !e.ctrlKey || (!enabled && holdingControl && !e.shiftKey);
    if (e.key.toLowerCase() === 's' && zoomShortcut && !e.altKey && !e.metaKey && !typing(e.target) && media && box.style.display === 'block') {
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat && typeof window.calciumZoomDownload === 'function') window.calciumZoomDownload(media.currentSrc || media.src);
      return;
    }
    if ((e.key === 'z' || e.key === 'Z') && zoomShortcut && !e.altKey && !e.metaKey && !typing(e.target)) {
      if (pinned) { hide(); e.preventDefault(); e.stopPropagation(); return; }
      if (media || timer) { pin(); e.preventDefault(); e.stopPropagation(); }
    }
  };
  const onDown = (e) => { if (!pinned) hide(); };
  const onWheel = () => { if (!pinned) hide(); };
  const onBlur = () => { holdingControl=false; pointerInside=false; if (!pinned||!enabled) hide(); };
  const opts = { capture: true, passive: true };
  const events = [['mouseover', onOver], ['mousemove', onMove], ['mouseout', onOut], ['mousedown', onDown], ['wheel', onWheel]];
  const keyOpts = { capture: true, passive: false };

  const api = {
    configure(on, backgrounds) { if (enabled !== on || useBackgrounds !== backgrounds) { enabled = on; useBackgrounds = backgrounds; hide(); } },
    on() { if (active) return; active = true; for (const [n, f] of events) document.addEventListener(n, f, opts); window.addEventListener('keydown', onKey, keyOpts); window.addEventListener('keyup', onControl, keyOpts); window.addEventListener('blur', onBlur); },
    off() { if (!active) return; active = false; for (const [n, f] of events) document.removeEventListener(n, f, opts); window.removeEventListener('keydown', onKey, keyOpts); window.removeEventListener('keyup', onControl, keyOpts); window.removeEventListener('blur', onBlur); holdingControl=false; pointerInside=false; pinned && unpinUi(); hide(); host.remove(); }
  };
  Object.defineProperty(window, KEY, { value: api });
  api.on();
})();
