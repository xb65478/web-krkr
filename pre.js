if (typeof self !== 'undefined' && typeof self.alert === 'undefined') {
    self.alert = function(msg) { console.warn("[WASM Alert Blocked]:", msg); };
}

if (typeof window !== 'undefined') {
    const originalWorker = window.Worker;
    const CHUNK_SIZE = 256 * 1024;
    const lruCache = new Map();
    const headCache = new Map();
    function cachedHead(url) {
        if (headCache.has(url)) return headCache.get(url);
        const p = fetch(url, { method: 'HEAD' }).then(res => {
            return { ok: res.ok, status: res.status, contentLength: Number(res.headers.get('Content-Length')) };
        }).catch(err => {
            headCache.delete(url);
            throw err;
        });
        headCache.set(url, p);
        return p;
    }

    window.Worker = function(url, options) {
        const w = new originalWorker(url, options);
        w.addEventListener('message', (e) => {
            if (e.data && e.data.cmd === 'krkr_io_size') {
                e.stopImmediatePropagation();
                const sab = e.data.sab;
                const int32 = new Int32Array(sab);
                const float64 = new Float64Array(sab);
                cachedHead(e.data.url).then(head => {
                    if (head.ok) {
                        float64[1] = head.contentLength;
                        int32[0] = 1;
                    } else { int32[0] = -1; }
                    Atomics.notify(int32, 0, 1);
                }).catch((err) => {
                    console.error("[JS Bridge] krkr_io_size fetch error for " + e.data.url + ":", err.message);
                    int32[0] = -1;
                    Atomics.notify(int32, 0, 1);
                });
            } else if (e.data && e.data.cmd === 'krkr_io_exist') {
                e.stopImmediatePropagation();
                const sab = e.data.sab;
                const int32 = new Int32Array(sab);
                cachedHead(e.data.url).then(head => {
                    int32[0] = head.ok ? 1 : -1;
                    Atomics.notify(int32, 0, 1);
                }).catch((err) => {
                    console.error("[JS Bridge] krkr_io_exist fetch error for " + e.data.url + ":", err.message);
                    int32[0] = -1;
                    Atomics.notify(int32, 0, 1);
                });
            } else if (e.data && e.data.cmd === 'krkr_io_read') {
                e.stopImmediatePropagation();
                const sab = e.data.sab;
                const int32 = new Int32Array(sab);
                const uint8 = new Uint8Array(sab, 16);
                const { offset, size, url } = e.data;

                const chunkIndex = Math.floor(offset / CHUNK_SIZE);
                const offsetInChunk = offset % CHUNK_SIZE;
                const isWithinChunk = (offset + size) <= (chunkIndex + 1) * CHUNK_SIZE;

                if (isWithinChunk && size <= CHUNK_SIZE) {
                    const key = url + '|' + chunkIndex;
                    if (lruCache.has(key)) {
                        console.log(`[Cache Hit] offset=${offset} size=${size} chunk=${chunkIndex}`);
                        const chunkData = lruCache.get(key);
                        lruCache.delete(key);
                        lruCache.set(key, chunkData);
                        
                        const dataToCopy = chunkData.slice(offsetInChunk, offsetInChunk + size);
                        uint8.set(dataToCopy);
                        
                        if (offset === 0) {
                            const hex = Array.from(dataToCopy.slice(0, 16))
                                .map(b => b.toString(16).padStart(2, '0'))
                                .join(' ');
                            console.log("[JS Bridge] 收到 offset=0 探针数据: " + hex);
                        }
                        
                        int32[1] = dataToCopy.byteLength;
                        int32[0] = 1;
                        Atomics.notify(int32, 0, 1);
                    } else {
                        console.log(`[Network Fetch] Fetching chunk=${chunkIndex}`);
                        const start = chunkIndex * CHUNK_SIZE;
                        const end = (chunkIndex + 1) * CHUNK_SIZE - 1;
                        fetch(url, { headers: { Range: `bytes=${start}-${end}` } })
                        .then(res => {
                            if (res.status === 206 || res.status === 200) return res.arrayBuffer();
                            throw new Error("HTTP " + res.status);
                        })
                        .then(buf => {
                            const chunkData = new Uint8Array(buf);
                            if (lruCache.size >= 32) {
                                const firstKey = lruCache.keys().next().value;
                                lruCache.delete(firstKey);
                            }
                            lruCache.set(key, chunkData);
                            
                            const dataToCopy = chunkData.slice(offsetInChunk, offsetInChunk + size);
                            uint8.set(dataToCopy);
                            
                            if (offset === 0) {
                                const hex = Array.from(dataToCopy.slice(0, 16))
                                    .map(b => b.toString(16).padStart(2, '0'))
                                    .join(' ');
                                console.log("[JS Bridge] 收到 offset=0 探针数据: " + hex);
                            }
                            
                            int32[1] = dataToCopy.byteLength;
                            int32[0] = 1;
                            Atomics.notify(int32, 0, 1);
                        })
                        .catch(err => {
                            console.error("[Network Fetch Error]", err);
                            int32[0] = -1;
                            Atomics.notify(int32, 0, 1);
                        });
                    }
                } else {
                    console.log(`[Network Fetch] Direct raw fetch offset=${offset} size=${size}`);
                    fetch(url, { headers: { Range: 'bytes=' + offset + '-' + (offset + size - 1) } })
                    .then(res => {
                        if (res.status === 206 || res.status === 200) return res.arrayBuffer();
                        throw new Error("HTTP " + res.status);
                    })
                    .then(buf => {
                        if (offset === 0) {
                            const hex = Array.from(new Uint8Array(buf).slice(0, 16))
                                .map(b => b.toString(16).padStart(2, '0'))
                                .join(' ');
                            console.log("[JS Bridge] 收到 offset=0 探针数据: " + hex);
                        }
                        uint8.set(new Uint8Array(buf));
                        int32[1] = buf.byteLength;
                        int32[0] = 1;
                        Atomics.notify(int32, 0, 1);
                    }).catch((err) => {
                        console.error("[Network Fetch Error]", err);
                        int32[0] = -1;
                        Atomics.notify(int32, 0, 1);
                    });
                }
            }
        });
        return w;
    };
}
