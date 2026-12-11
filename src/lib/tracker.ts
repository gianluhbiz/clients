const URL = import.meta.env.VITE_SUPABASE_URL as string
const KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string

/**
 * Snippet da incollare nei siti. Nessun cookie: invia solo pagina, provenienza
 * e utm_source alla funzione `track` su Supabase.
 * - Ignora localhost e browser automatici.
 * - Aprendo una volta il sito con ?notrack le tue visite non vengono più contate
 *   (vale per quel browser).
 * - Funziona anche con siti a pagina singola (React, Vue…).
 */
export function trackingSnippet(siteId: string) {
  return `<script>
(function(){try{if(/[?&]notrack/.test(location.search))localStorage.notrack="1";if(localStorage.notrack)return}catch(e){}
if(/^(localhost|127\\.|192\\.168\\.)/.test(location.hostname)||navigator.webdriver)return;
var u="${URL}/rest/v1/rpc/track",k="${KEY}",s="${siteId}",l;
function t(r){var p=location.pathname;if(p===l)return;l=p;
fetch(u,{method:"POST",keepalive:true,headers:{"Content-Type":"application/json",apikey:k},
body:JSON.stringify({p_site:s,p_path:p,p_referrer:r,p_source:new URLSearchParams(location.search).get("utm_source")})}).catch(function(){})}
t(document.referrer||null);
var h=history.pushState;history.pushState=function(){h.apply(this,arguments);t(null)};
addEventListener("popstate",function(){t(null)})})();
</script>`
}
