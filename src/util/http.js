// Request/response helpers for the dashboard's node:http server.

// accumulate a text body with a 1MB cap so a hostile POST can't exhaust the heap
export function readBody(req, res, cb) {
  let body = '';
  req.on('data', c => {
    body += c;
    if (body.length > 1024 * 1024) { res.writeHead(413).end(); req.destroy(); }
  });
  req.on('end', () => cb(body));
}

export const sendJson = (res, out) =>
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
