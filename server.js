const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = 8085;
const PUBLIC_DIR = __dirname;
const CLICK_LOG = '/tmp/web-krkr-clicks.log';
const KRKR_LOG = '/tmp/web-krkr-krkr.log';

const MIME_TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
  '.xp3': 'application/octet-stream',
  '.css': 'text/css',
  '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  console.log(`[HTTP] ${req.method} ${req.url} ${req.headers.range || ''}`);
  let parsedUrl = new URL(req.url, `http://${req.headers.host}`);
  let pathname = parsedUrl.pathname;
  if (pathname === '/__krkrlog') {
    const headers = {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Cache-Control': 'no-store'
    };
    if (req.method === 'OPTIONS') { res.writeHead(204, headers); res.end(); return; }
    if (req.method !== 'POST') { res.writeHead(405, headers); res.end(); return; }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; if (body.length > 4*1024*1024) req.destroy(); });
    req.on('end', () => {
      fs.appendFile(KRKR_LOG, body, () => {});
      res.writeHead(204, headers); res.end();
    });
    return;
  }
  if (pathname === '/__clicklog') {
    const headers = {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate'
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers);
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, headers);
      res.end('Method Not Allowed');
      return;
    }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 65536) req.destroy();
    });
    req.on('end', () => {
      fs.appendFile(CLICK_LOG, body.replace(/\n/g, ' ') + '\n', () => {});
      res.writeHead(204, headers);
      res.end();
    });
    return;
  }
  if (pathname === '/') {
    pathname = '/index.html';
  }
  
  const ext = path.parse(pathname).ext;
  const filePath = path.join(PUBLIC_DIR, pathname);
  
  fs.stat(filePath, (err, stats) => {
    if (err) {
      res.writeHead(404, {'Content-Type': 'text/plain'});
      res.end('Not Found');
      return;
    }
    
    const headers = {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Access-Control-Allow-Origin': '*',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate'
    };

    if (stats.isDirectory()) {
      fs.readdir(filePath, (err, files) => {
        if (err) {
          res.writeHead(500, headers);
          res.end();
          return;
        }
        let result = [];
        for (let f of files) {
          try {
            if (fs.statSync(path.join(filePath, f)).isFile()) {
              result.push(f);
            }
          } catch(e) {}
        }
        headers['Content-Type'] = 'text/plain';
        res.writeHead(200, headers);
        res.end(result.join('\n'));
      });
      return;
    }
    
    const mimeType = MIME_TYPES[ext] || 'application/octet-stream';
    const totalSize = stats.size;
    headers['Content-Type'] = mimeType;

    if (req.method === 'HEAD') {
      headers['Content-Length'] = totalSize;
      res.writeHead(200, headers);
      res.end();
      return;
    }

    let { range } = req.headers;
    if (range) {
      let parts = range.replace(/bytes=/, "").split("-");
      let start = parseInt(parts[0], 10);
      let end = parts[1] ? parseInt(parts[1], 10) : totalSize - 1;
      if (start >= totalSize) {
        headers['Content-Range'] = `bytes */${totalSize}`;
        res.writeHead(416, headers);
        res.end();
        return;
      }
      if (end >= totalSize) {
        end = totalSize - 1;
      }
      let chunksize = (end - start) + 1;
      
      headers['Content-Range'] = `bytes ${start}-${end}/${totalSize}`;
      headers['Content-Length'] = chunksize;
      res.writeHead(206, headers);
      fs.createReadStream(filePath, { start, end }).pipe(res);
    } else {
      headers['Content-Length'] = totalSize;
      res.writeHead(200, headers);
      fs.createReadStream(filePath).pipe(res);
    }
  });
});

server.listen(PORT, () => {
  console.log(`Server is running at http://127.0.0.1:${PORT}`);
});
