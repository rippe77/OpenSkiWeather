// Stamp only the staged files so a cached page always describes the build it loaded.
export function stageBuild(html, sw, commit, now = new Date()) {
  const revision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) ? commit : '';
  const builtAt = now.toISOString();
  const page = html.replace('data-revision="" data-built=""', `data-revision="${revision}" data-built="${builtAt}"`);
  // A new build of the same revision must also refresh the installed offline page.
  const worker = sw.replace(/'(luode-shell-\d+)'/, `'$1-${now.getTime()}'`);
  if (page === html || worker === sw) throw Error('Could not stamp the page and offline shell');
  return { html: page, sw: worker, info: { revision, builtAt } };
}
