// "Get Nowness": shows only the way to install that works on this phone and browser.
(() => {
  const $ = id => document.getElementById(id);
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/.test(ua);
  const wechat = /MicroMessenger/i.test(ua);
  // Other apps' own browsers: they cannot add anything to the home screen.
  const inApp = wechat || /FBAN|FBAV|FB_IAB|Instagram|Line\/|TikTok|musical_ly|BytedanceWebview|Snapchat|Twitter|LinkedInApp|Pinterest|Weibo|QQ\/|DingTalk|XiaoHongShu|discord/i.test(ua)
    || (android && /; wv\)/.test(ua)) || (ios && /GSA\//.test(ua));
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const app = new URL('../', location.href);   // where the app itself lives

  // ---------- words ----------
  const zh = (new URLSearchParams(location.search).get('lang') || navigator.language || '').toLowerCase();
  const hant = /^zh-(tw|hk|mo|hant)/.test(zh);
  const T = !zh.startsWith('zh') ? null : hant ? {
    line: '說出所想 · 留住此刻原本的樣子',
    add: '加到主畫面',
    androidHint: '它會成為一個有自己圖示的應用，沒有瀏覽器的網址列。',
    a1: '點瀏覽器選單 <b class="key">⋮</b>（或 <b class="key">≡</b>）。',
    a2: '選擇 <b>安裝應用程式</b> 或 <b>加到主畫面</b>。',
    a3: '點 <b>安裝</b>。Nowness 就在你的應用裡了。',
    androidDone: 'Nowness 已在主畫面上，從那裡打開。',
    i1: '點分享', i1b: 'Safari 裡它可能在 <b class="key">•••</b> 按鈕後面。',
    i2: '往下滑，點 <b>加入主畫面</b>。',
    i3: '保持 <b>以網頁 App 打開</b> 開啟，點 <b>加入</b>。',
    iosWhy: '之後都從主畫面打開 Nowness。那裡手機會保存你的卡片；在瀏覽器分頁裡，幾週沒打開可能會被清除。',
    inapp: '你是在別的應用裡打開的，這裡不能把 Nowness 加到主畫面。',
    inappHow: '點右上角 <b class="key">•••</b>，選擇「在瀏覽器打開」。',
    chrome: '用 Chrome 打開', copy: '複製連結', copied: '已複製',
    scan: '用手機相機對準這裡，就能在手機上取得 Nowness。',
    installed: 'Nowness 已經在這支手機上了。',
    foot: '不需要帳號。卡片留在你的手機上；可在設定裡備份。',
    tryHere: '或先在瀏覽器裡試試', open: '打開 Nowness',
  } : {
    line: '说出所想 · 留住此刻原本的样子',
    add: '添加到主屏幕',
    androidHint: '它会成为一个有自己图标的应用，没有浏览器地址栏。',
    a1: '点浏览器菜单 <b class="key">⋮</b>（或 <b class="key">≡</b>）。',
    a2: '选择 <b>安装应用</b> 或 <b>添加到主屏幕</b>。',
    a3: '点 <b>安装</b>。Nowness 就在你的应用里了。',
    androidDone: 'Nowness 已在主屏幕上，从那里打开。',
    i1: '点分享', i1b: 'Safari 里它可能在 <b class="key">•••</b> 按钮后面。',
    i2: '往下滑，点 <b>添加到主屏幕</b>。',
    i3: '保持 <b>作为网页 App 打开</b> 开启，点 <b>添加</b>。',
    iosWhy: '之后都从主屏幕打开 Nowness。那里手机会保存你的卡片；在浏览器标签页里，几周没打开可能会被清除。',
    inapp: '你是在别的应用里打开的，这里不能把 Nowness 添加到主屏幕。',
    inappHow: '点右上角 <b class="key">•••</b>，选择“在浏览器打开”。',
    chrome: '用 Chrome 打开', copy: '复制链接', copied: '已复制',
    scan: '用手机相机对准这里，就能在手机上获取 Nowness。',
    installed: 'Nowness 已经在这部手机上了。',
    foot: '不需要账号。卡片留在你的手机上；可在设置里备份。',
    tryHere: '或先在浏览器里试试', open: '打开 Nowness',
  };
  const say = (k, en) => (T && T[k]) || en;
  if (T) {
    document.documentElement.lang = hant ? 'zh-Hant' : 'zh-Hans';
    document.querySelectorAll('[data-t]').forEach(el => { if (T[el.dataset.t]) el.innerHTML = T[el.dataset.t]; });
  }

  // ---------- which way ----------
  const show = id => { $(id).hidden = false; document.body.dataset.way = id; };
  if (standalone) {
    show('installed');
    const a = document.querySelector('.foot .link');
    a.textContent = say('open', 'open Nowness');
  } else if (inApp) {
    show('inapp');
    if (!wechat && !/QQ\/|Weibo|DingTalk/i.test(ua)) $('inappHow').innerHTML = ios
      ? 'Tap the <b class="key">•••</b> or share button and choose Open in Safari (or Open in browser).'
      : 'Tap ⋮ (top right) and choose Open in Chrome, or tap the button below.';
    if (T && !wechat) $('inappHow').innerHTML = T.inappHow;
    if (android && !wechat) {
      const c = $('chromeBtn');
      c.href = `intent://${location.host}${location.pathname}${location.search}#Intent;scheme=https;package=com.android.chrome;end`;
      c.hidden = false;
    }
  } else if (ios) {
    show('ios');
  } else if (android) {
    show('android');
  } else {
    show('desktop');
    try {
      const q = qrcode(0, 'M');
      q.addData(location.href.split('#')[0]);
      q.make();
      $('qr').innerHTML = q.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
    } catch { $('qr').hidden = true; }
  }

  // ---------- Android: one button ----------
  // Chrome, Edge and Samsung Internet hand us the install prompt; if none comes (Firefox, or it is already
  // installed), the button opens the short steps instead.
  let prompt = null;
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); prompt = e; });
  addEventListener('appinstalled', () => {
    $('installBtn').hidden = true; $('androidHint').hidden = true; $('androidSteps').hidden = true;
    $('androidDone').hidden = false;
  });
  $('installBtn').addEventListener('click', async () => {
    if (!prompt) { $('androidSteps').hidden = false; $('androidHint').hidden = true; return; }
    prompt.prompt();
    const { outcome } = await prompt.userChoice.catch(() => ({}));
    prompt = null;
    if (outcome !== 'accepted') $('androidSteps').hidden = false;
  });

  // ---------- copy link ----------
  $('copyBtn').addEventListener('click', async () => {
    const url = location.href.split('#')[0];
    try { await navigator.clipboard.writeText(url); }
    catch {
      const t = document.createElement('textarea'); t.value = url; document.body.append(t); t.select();
      try { document.execCommand('copy'); } catch {}
      t.remove();
    }
    $('copyBtn').textContent = say('copied', 'copied');
  });

  // The foot link always goes to the app itself.
  document.querySelector('.foot .link').href = app.href;
})();
