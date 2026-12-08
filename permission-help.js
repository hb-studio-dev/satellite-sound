/* Permission recovery for location and absolute device heading. No permission is
   requested here except through the explicit retry callback supplied by the app. */
(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  // Only use browser-provided identity hints; never infer Chrome from a
  // generic Chromium UA, or try to bypass a browser's privacy protections.
  function detectEnvironment(nav=navigator){
    const ua=nav.userAgent||'',hint=nav.userAgentData?.platform||'';
    const brands=(nav.userAgentData?.brands||[]).map(item=>item.brand);
    const has=brand=>brands.includes(brand);
    let os='';
    if(/iPad/i.test(ua)||(/Macintosh/i.test(ua)&&nav.maxTouchPoints>1))os='iPadOS';
    else if(/iPhone|iPod/i.test(ua)||hint==='iOS')os='iOS';
    else if(/Android/i.test(ua)||hint==='Android')os='Android';
    else if(/CrOS/i.test(ua)||hint==='Chrome OS')os='ChromeOS';
    else if(/Windows/i.test(ua)||hint==='Windows')os='Windows';
    else if(/Macintosh|Mac OS X/i.test(ua)||hint==='macOS')os='macOS';
    else if(/Linux/i.test(ua)||hint==='Linux')os='Linux';
    const inApp=/Instagram|FBAN|FBAV|Line\/|; wv\)|\bWebView\b/i.test(ua);
    let browser='';
    if(inApp)return {os,browser,inApp};
    if(/\bBrave\b/i.test(ua)||has('Brave'))browser='Brave';
    else if(/Edg(?:A|iOS)?\/|Edge\//i.test(ua)||has('Microsoft Edge'))browser='Edge';
    else if(/OPR\/|OPiOS\/|Opera(?:\/| Mobi)/i.test(ua)||has('Opera'))browser='Opera';
    else if(/Vivaldi\//i.test(ua)||has('Vivaldi'))browser='Vivaldi';
    else if(/SamsungBrowser\//i.test(ua)||has('Samsung Internet'))browser='Samsung Internet';
    else if(/DuckDuckGo\//i.test(ua))browser='DuckDuckGo';
    else if(/Waterfox|LibreWolf|PaleMoon|SeaMonkey|YaBrowser|UCBrowser/i.test(ua))browser='';
    else if(/Firefox\/|FxiOS\//i.test(ua))browser='Firefox';
    else if(/CriOS\//i.test(ua)||has('Google Chrome'))browser='Chrome';
    else if(/Version\/[\d.]+.*Safari\//i.test(ua)&&!/(Chrome|Chromium)\//i.test(ua)&&['macOS','iOS','iPadOS'].includes(os))browser='Safari';
    // Brave may report the Chrome or Safari UA. Wait for its supported API
    // rather than briefly showing the wrong vendor's instructions.
    if(typeof nav.brave?.isBrave==='function'&&['','Chrome','Safari'].includes(browser))browser='';
    return {os,browser,inApp};
  }
  const labels={ja:'権限の設定',en:'Permission help','zh-Hans':'权限设置','zh-Hant':'權限設定',ko:'권한 설정',fr:'Autorisations',de:'Berechtigungen',es:'Permisos',pt:'Permissões',it:'Autorizzazioni',ru:'Разрешения'};
  const status={ja:'現在地を取得できません。「権限の設定」から確認してください。',en:'Location unavailable. Open Permission help to try again.','zh-Hans':'无法获取位置。请打开权限设置。','zh-Hant':'無法取得位置。請開啟權限設定。',ko:'현재 위치를 가져올 수 없습니다. 권한 설정을 확인하세요.',fr:'Position indisponible. Ouvrez les autorisations.',de:'Standort nicht verfügbar. Öffnen Sie die Berechtigungen.',es:'Ubicación no disponible. Abre Permisos.',pt:'Localização indisponível. Abra Permissões.',it:'Posizione non disponibile. Apri Autorizzazioni.',ru:'Местоположение недоступно. Откройте настройки разрешений.'};
  const copy={
    ja:{
      location:'位置情報を利用するには',compass:'コンパスを利用するには',
      deniedLocation:'位置情報へのアクセスが許可されていません。以前に拒否している場合、許可の確認画面が表示されないことがあります。',
      deniedCompass:'コンパスに必要なモーションセンサーへのアクセスが許可されていません。',
      unavailableLocation:'現在地を取得できませんでした。端末の位置情報設定や通信状況を確認してください。',
      timeoutLocation:'現在地の取得に時間がかかっています。位置情報サービスが有効か確認してください。',
      unavailableCompass:'端末から絶対方位を取得できませんでした。設定でセンサーが無効か、端末がコンパスに対応していない可能性があります。',
      insecure:'位置情報・モーションセンサーは安全な接続が必要です。HTTPSの公開ページを開いてください。',
      unsupportedLocation:'このブラウザでは位置情報を利用できません。対応するブラウザで開いてください。',
      unsupportedCompass:'このブラウザではコンパスを利用できません。対応するセンサーを搭載したスマートフォンでお試しください。',
      retry:'設定後に再試行',dismiss:'閉じる',docs:'公式ヘルプ',inApp:'アプリ内ブラウザ',
      locationNote:'位置情報は頭上の衛星を計算するために使用し、軌道データの配信元には送信しません。',
      compassNote:'コンパスは任意です。許可しなくても北を上にした表示と音を楽しめます。',
      lastLocation:'この画面に戻り、「設定後に再試行」を押します。必要に応じてページを再読み込みしてください。',
      lastCompass:'この画面に戻り、「設定後に再試行」を押して、確認画面が出たら許可します。再表示されない場合はタブを開き直すか、別の対応ブラウザでお試しください。',
      motionCheck:'ブラウザのサイト設定に「モーションセンサー」などの項目があれば、このサイトで許可してください。',
      phone:'方位センサーのあるスマートフォンでお試しください。',
      secureStep:'SATELLITONEのHTTPSの公開ページを、通常のブラウザで開き直してください。'
    },
    en:{
      location:'Enable location access',compass:'Enable compass access',
      deniedLocation:'Location access is not allowed. If you previously blocked it, the permission prompt may no longer appear.',
      deniedCompass:'Access to the motion sensors needed for the compass has not been allowed.',
      unavailableLocation:'Your location could not be determined. Check your device location services and connection.',
      timeoutLocation:'Getting your location is taking longer than expected. Check that location services are enabled.',
      unavailableCompass:'No absolute heading was received. Motion sensors may be blocked or the device may not have a supported compass.',
      insecure:'Location and motion sensors require a secure connection. Open the HTTPS version of the site.',
      unsupportedLocation:'Location is not available in this browser. Open the site in a supported browser.',
      unsupportedCompass:'Compass access is not available in this browser. Try a phone with supported orientation sensors.',
      retry:'Try again after changing settings',dismiss:'Close',docs:'Official help',inApp:'In-app browser',
      locationNote:'Your location is used to calculate the satellites above you and is not sent to the orbital data provider.',
      compassNote:'Compass Mode is optional. You can still enjoy the north-up display and sound without it.',
      lastLocation:'Return here and select Try again. Reload the page if necessary.',
      lastCompass:'Return here, select Try again and allow access if prompted. If the prompt does not return, reopen the tab or try another supported browser.',
      motionCheck:'If your browser offers a Motion sensors permission in site settings, allow it for this site.',
      phone:'Try a smartphone equipped with a compass.',
      secureStep:'Open the public HTTPS SATELLITONE page in a regular browser.'
    }
  };
  // Browser and OS instructions are kept separate so mobile browsers never
  // receive desktop menu paths (even when their UA uses a desktop layout).
  const commonSite={
    ja:'アドレスバーのサイト情報や、利用中のブラウザのサイト権限設定から、このサイトの位置情報を許可してください。',
    en:'Open the site information or site permissions in your browser and allow location access for this site.'
  };
  const osLocation={
    ios:{
      ja:'端末の「設定」→「プライバシーとセキュリティ」→「位置情報サービス」をオンにし、「SafariのWebサイト」の位置情報アクセスを許可します。',
      en:'In Settings → Privacy & Security → Location Services, enable Location Services and allow location for Safari Websites.'
    },
    Android:{
      ja:'Androidの「設定」→「位置情報」をオンにし、「アプリ」→利用中のブラウザ→「権限」→「位置情報」で使用中のアクセスを許可します。',
      en:'Turn on Location in Android Settings, then open Apps → your browser → Permissions → Location and allow access while using the app.'
    },
    macOS:{
      ja:'Macの「システム設定」→「プライバシーとセキュリティ」→「位置情報サービス」をオンにし、利用中のブラウザを許可します。',
      en:'In Mac System Settings → Privacy & Security → Location Services, turn on location services and allow your browser.'
    },
    Windows:{
      ja:'Windowsの「設定」→「プライバシーとセキュリティ」（Windows 10では「プライバシー」）→「位置情報」で、位置情報サービスと該当するアプリのアクセスを確認します。',
      en:'In Windows Settings → Privacy & security (Privacy on Windows 10) → Location, enable location services and check the relevant app access options.'
    },
    ChromeOS:{
      ja:'Chromebookの設定で位置情報へのアクセスが制限されていないか確認してください。',
      en:'Check your Chromebook settings for restrictions on location access.'
    },
    Linux:{
      ja:'Linuxのデスクトップ環境で位置情報サービスが利用可能な場合は有効にしてください。',
      en:'If your Linux desktop environment provides location services, make sure they are enabled.'
    },
    other:{
      ja:'端末の設定で位置情報サービスを有効にし、利用中のブラウザに位置情報へのアクセスを許可してください。',
      en:'Enable location services in your device settings and allow location access for your browser.'
    }
  };
  const browserLocation={
    safariMac:{
      ja:'Safariの「設定」→「Webサイト」→「位置情報」で、このサイトを「許可」または「確認」に変更します。',
      en:'In Safari Settings → Websites → Location, set this site to Allow or Ask.',
      docs:'https://support.apple.com/en-ie/guide/safari/ibrw7f78f7fe/mac'
    },
    safariIOS:{
      ja:'Safariのアドレスバーのページメニューから「Webサイトの設定」を開き、このサイトの位置情報を「許可」または「確認」に変更します。',
      en:'Open Safari’s page menu → Website Settings, then set Location for this site to Allow or Ask.',
      docs:'https://support.apple.com/guide/iphone/browse-the-web-privately-iphb01fc3c85/27/ios'
    },
    chromeDesktop:{
      ja:'Chromeのアドレスバー左側のサイト情報アイコンからサイトの設定を開き、「位置情報」を許可してください。',
      en:'Use the site information icon next to the Chrome address bar to open site settings and allow Location.',
      docs:'https://support.google.com/chrome/answer/142065'
    },
    chromeAndroid:{
      ja:'Chromeのメニューから「設定」→「サイトの設定」→「位置情報」を開き、このサイトのブロックを解除します。',
      en:'In Chrome, open Settings → Site settings → Location and remove the block for this site.',
      docs:'https://support.google.com/chrome/answer/142065?co=GENIE.Platform%3DAndroid'
    },
    edgeDesktop:{
      ja:'Edgeのアドレスバー左側のサイト情報アイコンから、このサイトの権限を開き、位置情報を「許可」または「確認」に変更します。',
      en:'In Edge, open the site information icon next to the address bar and change Location in this site’s permissions to Allow or Ask.',
      docs:'https://support.microsoft.com/en-us/edge/location-and-privacy-in-microsoft-edge'
    },
    firefoxDesktop:{
      ja:'Firefoxの「設定」で「位置情報」を検索し、許可設定を開いて、このサイトの拒否を解除してください。',
      en:'Search for Location in Firefox Settings, open the location permissions, and remove the block for this site.',
      docs:'https://support.mozilla.org/kb/does-firefox-share-my-location-websites'
    },
    firefoxAndroid:{
      ja:'Firefoxのアドレスバー横のサイト情報・権限アイコンから、このサイトの位置情報の拒否を解除してください。',
      en:'Use Firefox’s site information or permissions icon by the address bar to clear the site’s location block.'
    },
    brave:{
      ja:'Braveのアドレスバーのサイト情報、またはサイトの権限設定から、位置情報がブロックされていないか確認してください。',
      en:'In Brave, check site information or site permission settings to make sure Location is not blocked.'
    }
  };
  const embedded={
    ja:'アプリ内ブラウザでは位置情報やセンサーへのアクセスが制限される場合があります。アプリのメニューから通常使用している外部ブラウザでこのページを開いてください。',
    en:'In-app browsers may restrict location or sensor access. Use the app menu to open this page in your regular external browser.'
  };
  function guidance(env,kind,reason,locale,c){
    const {os,browser,inApp}=env,ios=os==='iOS'||os==='iPadOS',mobile=ios||os==='Android';
    if(reason==='insecure')return {steps:[c.secureStep]};
    if(inApp)return {steps:[embedded[locale],kind==='location'?c.lastLocation:c.lastCompass]};
    if(kind==='location'){
      let guide=commonSite;
      if(browser==='Safari'&&ios)guide=browserLocation.safariIOS;
      else if(browser==='Safari'&&os==='macOS')guide=browserLocation.safariMac;
      else if(browser==='Chrome'&&os==='Android')guide=browserLocation.chromeAndroid;
      else if(browser==='Chrome'&&!mobile&&os)guide=browserLocation.chromeDesktop;
      else if(browser==='Edge'&&!mobile&&os)guide=browserLocation.edgeDesktop;
      else if(browser==='Firefox'&&os==='Android')guide=browserLocation.firefoxAndroid;
      else if(browser==='Firefox'&&!mobile&&os)guide=browserLocation.firefoxDesktop;
      else if(browser==='Brave'&&!ios)guide=browserLocation.brave;
      else if(ios)guide={ja:'利用中のブラウザでサイトの位置情報を拒否している場合は、その権限設定から解除してください。',en:'If location for this site is blocked in your browser, clear the block in its permission settings if available.'};
      const system=osLocation[ios?'ios':os]||osLocation.other;
      // Keep the system step applicable to the detected OS, including when
      // the exact browser brand was hidden or is not supported by our guides.
      const systemStep=ios&&browser!=='Safari'
        ? (locale==='ja'?'端末の「設定」→「プライバシーとセキュリティ」→「位置情報サービス」をオンにし、利用中のブラウザの位置情報アクセスを許可します。':'In Settings → Privacy & Security → Location Services, enable Location Services and allow location access for your browser.')
        : system[locale];
      const docs=browser==='Safari'&&os==='iPadOS'
        ? 'https://support.apple.com/en-euro/guide/ipad/ipad8ea0fc1a/27/ipados/27' : guide.docs;
      return {steps:[guide[locale],systemStep,c.lastLocation],docs};
    }
    let motion=c.motionCheck,docs;
    if(ios){
      const app=browser||(locale==='ja'?'利用中のブラウザ':'your browser');
      motion=locale==='ja'
        ? app+'でモーション・方向へのアクセスが制限されていないか確認してください。コンパスを有効にした際に許可の確認画面が出る場合は許可してください。'
        : 'Check '+app+' for motion and orientation restrictions. Allow access if a prompt appears when enabling Compass Mode.';
    }else if(browser==='Chrome'&&os==='Android'){
      motion=locale==='ja'
        ? 'Chromeの「設定」→「サイトの設定」→「モーションセンサー」で、このサイトのアクセスを許可してください。'
        : 'In Chrome Settings → Site settings → Motion sensors, allow access for this site.';
      docs='https://support.google.com/chrome/answer/114662?co=GENIE.Platform%3DAndroid';
    }else if(['Chrome','Brave','Edge'].includes(browser)){
      motion=locale==='ja'
        ? browser+'のサイト権限設定に「モーションセンサー」などの項目がある場合、このサイトで許可してください。'
        : 'If '+browser+' offers a motion sensors permission in site settings, allow it for this site.';
    }
    const steps=[motion];
    if(!mobile||reason==='unsupported'||reason==='unavailable')steps.push(c.phone);
    steps.push(c.lastCompass);
    return {steps,docs};
  }
  window.SatellitePermissionHelp=class {
    constructor({language,retry}){
      this.language=language;this.retry=retry;this.dialog=$('permissionHelp');this.button=$('permissionHelpButton');
      this.issues={};this.kind=null;this.pending=null;this.shown=new Set();
      this.environment=detectEnvironment();
      if(!this.environment.inApp&&typeof navigator.brave?.isBrave==='function'){
        // Non-blocking detection; never delay the permission dialog or retry gesture.
        Promise.resolve().then(()=>navigator.brave.isBrave()).then(isBrave=>{
          if(isBrave===true){this.environment={...this.environment,browser:'Brave'};this.refresh();}
        }).catch(()=>{});
      }
      this.button.addEventListener('click',()=>this.open(this.issues.location?'location':'compass'));
      const close=()=>this.dialog.close();
      $('permissionClose').addEventListener('click',close);
      $('permissionDismiss').addEventListener('click',close);
      $('permissionRetry').addEventListener('click',()=>{
        const kind=this.kind;close();
        // Call directly from the click: iOS motion permission requires a user gesture.
        this.shown.delete(kind);this.retry(kind);
      });
      this.dialog.addEventListener('close',()=>this.flush());
      this.refresh();
    }
    locationStatus(){return status[this.language()]||status.en;}
    refresh(){
      this.button.textContent=labels[this.language()]||labels.en;
      this.button.hidden=!Object.keys(this.issues).length;
      if(this.dialog.open)this.render(this.kind);
    }
    report(kind,reason){
      this.issues[kind]=reason;this.refresh();
      if(this.shown.has(kind))return;
      if(document.documentElement.dataset.view!=='sky'){this.pending=kind;return;}
      if(this.dialog.open&&this.kind!==kind){this.pending=kind;return;}
      this.open(kind);
    }
    flush(){
      if(this.pending&&this.issues[this.pending]&&!this.dialog.open)this.open(this.pending);
    }
    resolved(kind){
      delete this.issues[kind];this.shown.delete(kind);
      if(this.pending===kind)this.pending=null;
      if(this.dialog.open&&this.kind===kind)this.dialog.close();
      this.refresh();
    }
    reset(){
      this.pending=null;this.shown.clear();this.issues={};
      if(this.dialog.open)this.dialog.close();
      this.refresh();
    }
    open(kind){
      if(!this.issues[kind])return;
      this.kind=kind;this.shown.add(kind);if(this.pending===kind)this.pending=null;
      this.render(kind);
      if(!this.dialog.open)this.dialog.showModal();
    }
    render(kind){
      const ja=this.language()==='ja',locale=ja?'ja':'en',c=copy[locale];
      const env=this.environment,reason=this.issues[kind];
      const suffix=kind==='location'?'Location':'Compass';
      $('permissionTitle').textContent=c[kind];
      $('permissionReason').textContent=c[reason==='insecure'?'insecure':reason+suffix]||c['unavailable'+suffix];
      const platformLabel=[env.os,env.inApp?c.inApp:env.browser].filter(Boolean).join(' · ');
      const platform=$('permissionPlatform');platform.textContent=platformLabel;platform.hidden=!platformLabel;
      const {steps,docs}=guidance(env,kind,reason,locale,c);
      $('permissionSteps').replaceChildren(...steps.map(step=>{
        const li=document.createElement('li');li.textContent=step;return li;
      }));
      $('permissionNote').textContent=c[kind+'Note'];
      $('permissionRetry').textContent=c.retry;$('permissionDismiss').textContent=c.dismiss;
      $('permissionClose').setAttribute('aria-label',c.dismiss);
      const link=$('permissionDocs');link.hidden=!docs;link.textContent=c.docs;
      if(docs)link.href=docs;else link.removeAttribute('href');
    }
  };
})();
