// Service worker mínimo: permite instalar o app; tudo continua vindo da rede (os dados precisam estar atualizados).
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', () => {})
