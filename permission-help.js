/* Permission recovery for location and absolute device heading. No permission is
   requested here except through the explicit retry callback supplied by the app. */
(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  function platform(ua=navigator.userAgent,touch=navigator.maxTouchPoints){
    if(/Instagram|FBAN|FBAV|Line\/|; wv\)/i.test(ua))return 'inApp';
    if(/iPhone|iPad|iPod/i.test(ua)||(/Macintosh/i.test(ua)&&touch>1))return 'ios';
    if(/Android/i.test(ua))return 'android';
    return 'other';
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
      retry:'設定後に再試行',dismiss:'閉じる',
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
      retry:'Try again after changing settings',dismiss:'Close',
      locationNote:'Your location is used to calculate the satellites above you and is not sent to the orbital data provider.',
      compassNote:'Compass Mode is optional. You can still enjoy the north-up display and sound without it.',
      lastLocation:'Return here and select Try again. Reload the page if necessary.',
      lastCompass:'Return here, select Try again and allow access if prompted. If the prompt does not return, reopen the tab or try another supported browser.',
      motionCheck:'If your browser offers a Motion sensors permission in site settings, allow it for this site.',
      phone:'Try a smartphone equipped with a compass.',
      secureStep:'Open the public HTTPS SATELLITONE page in a regular browser.'
    }
  };
  const guides={
    ios:{
      ja:['ブラウザのサイト情報・Webサイトの設定などから、このサイトの位置情報を許可します。','端末の「設定」→「プライバシーとセキュリティ」→「位置情報サービス」をオンにし、利用中のブラウザの位置情報アクセスを許可します。'],
      en:['Open your browser’s site information or website settings and allow location access for this site.','In Settings → Privacy & Security → Location Services, enable location services and allow location access for the browser you are using.'],
      motionJa:['利用中のブラウザのサイト設定で、モーションセンサーや方向へのアクセスが制限されていないか確認してください。'],
      motionEn:['Check your browser’s site settings for any restrictions on motion and orientation access.']},
    android:{
      ja:['アドレスバーのサイト情報、またはブラウザのサイト設定から、このサイトの位置情報を許可します。','Androidの「設定」→「位置情報」をオンにし、「アプリ」→利用中のブラウザ→「権限」から位置情報を許可します。'],
      en:['From the address bar’s site information or your browser’s site settings, allow location access for this site.','Turn on Android Location, then allow Location in Settings → Apps → your browser → Permissions.']},
    inApp:{
      ja:['SNSやメッセージアプリ内のブラウザでは必要な権限が制限される場合があります。アプリのメニューから通常利用している外部ブラウザでこのページを開いてください。'],
      en:['In-app browsers may restrict the required permissions. Use the app menu to open this page in your regular external browser.']},
    other:{
      ja:['サイト情報または利用中のブラウザの権限設定で、このサイトの位置情報を許可します。','端末の設定で位置情報サービスを有効にし、利用中のブラウザに位置情報へのアクセスを許可します。'],
      en:['Allow location for this site in the site information or permission settings of the browser you are using.','Enable location services in your device settings and allow location access for your browser.']}
  };
  window.SatellitePermissionHelp=class {
    constructor({language,retry}){
      this.language=language;this.retry=retry;this.dialog=$('permissionHelp');this.button=$('permissionHelpButton');
      this.issues={};this.kind=null;this.pending=null;this.shown=new Set();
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
      const key=platform(),g=guides[key],reason=this.issues[kind];
      const suffix=kind==='location'?'Location':'Compass';
      $('permissionTitle').textContent=c[kind];
      $('permissionReason').textContent=c[reason==='insecure'?'insecure':reason+suffix]||c['unavailable'+suffix];
      let steps;
      if(reason==='insecure')steps=[c.secureStep];
      else if(kind==='location')steps=[...g[locale],c.lastLocation];
      else if(key==='inApp')steps=[...g[locale],c.lastCompass];
      else steps=[...(g[ja?'motionJa':'motionEn']||[c.motionCheck,c.phone]),c.lastCompass];
      $('permissionSteps').replaceChildren(...steps.map(step=>{
        const li=document.createElement('li');li.textContent=step;return li;
      }));
      $('permissionNote').textContent=c[kind+'Note'];
      $('permissionRetry').textContent=c.retry;$('permissionDismiss').textContent=c.dismiss;
      $('permissionClose').setAttribute('aria-label',c.dismiss);
    }
  };
})();
