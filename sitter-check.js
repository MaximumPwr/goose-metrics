'use strict';

// app.js shows #guest as soon as it runs. If it's still hidden, this phone has kept an
// older app.js that doesn't know this page: throw the saved copies away and load again, once.
(async () => {
  if (!document.getElementById('guest').hidden || sessionStorage.getItem('goose-retried')) return;
  sessionStorage.setItem('goose-retried', '1');
  if (window.caches) await Promise.all((await caches.keys()).map((name) => caches.delete(name)));
  location.reload();
})();
