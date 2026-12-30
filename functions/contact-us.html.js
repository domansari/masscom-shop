export function onRequest() {
  return new Response('This page is no longer available.', {
    status: 410,
    headers: {'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'}
  });
}
