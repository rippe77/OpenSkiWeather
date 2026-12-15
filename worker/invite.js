// This small page is the only public HTML. It runs before any map or analytics code.
export function invitePage(nonce, status) {
  const waiting = status === 503;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#101819">
<title>Private beta · OpenSkiWeather</title>
<link rel="icon" href="data:,">
<style nonce="${nonce}">
  :root{color-scheme:dark;font:16px/1.5 system-ui,sans-serif;color:#f4f6ed;background:#0d1819}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;min-height:100svh;display:grid;place-items:center;
    background:radial-gradient(ellipse at 60% 70%,#1d413a,transparent 68%)}
  main{position:relative;max-width:29rem;margin:1.25rem;padding:clamp(1.6rem,6vw,2.6rem);overflow:hidden;
    border-radius:1.75rem;background:#111f20;border:1px solid #3c5550;box-shadow:0 12px 64px #07111080}
  header{display:flex;align-items:center;font-size:1.125rem;letter-spacing:-.04em}
  svg{display:block;width:2.55rem;height:2.55rem;margin-right:.65rem}
  span,small{color:#c0ef82}small{display:block;font:600 .8rem/1.4 ui-monospace,monospace;text-transform:uppercase;
    letter-spacing:.13em;margin-top:3rem}
  h1{font-size:clamp(1.8rem,6vw,2.4rem);line-height:1.06;letter-spacing:-.045em;margin:.55rem 0 1rem}
  p{margin:0;color:#b9ccc7;min-height:4.5em}
</style>
</head>
<body>
<main>
<header>
<svg viewBox="0 0 48 48" aria-hidden="true">
 <rect width="48" height="48" rx="11" fill="#c0ef82"/>
 <path d="M5 36 22 13l8 12 4-5 10 16H5Zm10-5h12l-6-9Z" fill="#10201e" fill-rule="evenodd"/>
 <path d="M34 6v11m-5-8 10 5m0-5-10 5" stroke="#10201e" stroke-width="2.2" stroke-linecap="round"/>
</svg>
<strong>Open<span>Ski</span>Weather</strong>
</header>
<small>Private beta</small>
<section role="status" aria-live="polite">
<h1 id="title">${waiting ? 'Beta unavailable' : 'Invitation required'}</h1>
<p id="message">${waiting ? 'Access is being set up. Please try your invitation link again later.' : 'Open the full invitation link you received to view the mountain weather map on this device.'}</p>
</section>
<noscript>Enable JavaScript to open the map.</noscript>
</main>
<script nonce="${nonce}">
async function openInvitation() {
  if (!location.hash) return;
  const keys = new URLSearchParams(location.hash.slice(1)).getAll('key');
  history.replaceState(null, '', location.pathname);
  if (${waiting}) return;
  const show = (title, message) => {
    document.getElementById('title').textContent = title;
    document.getElementById('message').textContent = message;
  };
  const invalid = () => show('Link unavailable', 'This invitation is incomplete or has been revoked. Ask the person who shared it for a new link.');
  if (keys.length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(keys[0])) return invalid();
  show('Opening your map…', 'Checking your invitation on this device.');
  try {
    const response = await fetch('/session', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      headers: { 'Content-Type': 'text/plain', 'X-OSW-Invite': '1' }, body: keys[0],
    });
    if (response.status === 204) location.replace('/');
    else if (response.status === 403) invalid();
    else throw Error();
  } catch {
    show('Could not connect', 'Check your connection and reopen the original invitation link.');
  }
}
window.addEventListener('hashchange', openInvitation);
openInvitation();
</script>
</body></html>`;
}
