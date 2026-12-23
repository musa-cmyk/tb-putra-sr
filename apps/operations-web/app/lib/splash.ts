// SPLASH-01: shared by the layout (server) and the opening screen (browser).
export const SPLASH_KEY = 'tbpsr.splash.seen';
/** Runs before the first paint: a tab that has already shown the opening goes straight to work. */
export const splashSkipScript = `try{if(sessionStorage.getItem('${SPLASH_KEY}'))document.documentElement.dataset.splash='off'}catch(e){}`;
