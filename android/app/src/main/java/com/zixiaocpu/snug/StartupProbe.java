package com.zixiaocpu.snug;

/** Use syntax that old WebViews can parse even when the application bundle cannot run. */
final class StartupProbe {
    static final String SCRIPT = "(function(){"
            + "var v=/Chrome\\/(\\d+)/.exec(navigator.userAgent);"
            + "if((v && +v[1]<105)||!window.isSecureContext||!window.crypto||!window.crypto.randomUUID)return 1;"
            + "try{if(!window.indexedDB)return 2}catch(e){return 2}"
            + "if(document.querySelector('[role=alert]') && document.querySelector('button'))return 3;"
            + "if(document.readyState==='complete' && (!window.SnugNative||typeof window.snugNativeEvent!=='function'"
            + "||!document.styleSheets.length))return 4;return 0})()";
    private StartupProbe() {}
}
