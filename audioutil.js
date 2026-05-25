// 绑定全局音频播放对象
window.krAudio = window.krAudio || {
    _tracks: [],
    _prefix: '/audio/',
    play: function(src, track, loop){
        loop = loop || false;
        if(this._tracks[track]){
            // 音轨已存在，可以直接play
            this._tracks[track].src = this._prefix + src;
            this._tracks[track].loop = loop;
            this._tracks[track].play();
        }else{
            // 音轨不存在，先创建audio
            let audio = new Audio(this._prefix + src);
            audio.loop = loop;
            this._tracks[track] = audio;
            audio.play();
        }
    },
    stop: function(track){
        // TODO audio没有stop功能，这里先这样做着先
        if(this._tracks[track]) {
            this._tracks[track].pause();
            this._tracks[track].src = '';
        }
    },
    pause: function(track){
        if(this._tracks[track]) {
            this._tracks[track].pause();
        }
    },
    // 设置音量
    setVolume: function(track, vol) {
        if(this._tracks[track]) {
            this._tracks[track].volume = vol;
        }
    }
};

(function () {
    if (window.__krkrDirectWebAudio) return;

    const CTRL = {
        WRITE_POS: 0,
        READ_POS: 1,
        FILL_BYTES: 2,
        PLAYING: 3,
        VOLUME_X1000: 4,
        PAN_X1000: 5,
        UNDERRUNS: 6,
        DROPPED_BYTES: 7,
        PLAYED_LO: 8,
        PLAYED_HI: 9,
        GENERATION: 10,
        DESTROYED: 11,
        READY: 12,
        FAILED: 13
    };
    const CTRL_INTS = 16;
    const WORKLET_NAME = 'krkr-direct-pcm-sink';

    let nextSinkId = 1;
    let audioContext = null;
    let workletPromise = null;
    let workletReady = false;
    let lastError = '';
    const sinks = new Map();

    function hasSharedArrayBuffer() {
        return typeof SharedArrayBuffer === 'function' && !!window.crossOriginIsolated;
    }

    function workletSource() {
        return `
class KrkrDirectPCMSink extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = options.processorOptions || {};
    this.ctrl = new Int32Array(o.ctrl, o.ctrlOffset || 0, ${CTRL_INTS});
    this.pcm = new Uint8Array(o.pcm, o.pcmOffset || 0, o.capacity | 0);
    this.capacity = o.capacity | 0;
    this.channels = Math.max(1, o.channels | 0);
    this.bits = o.bits | 0;
    this.sourceRate = Math.max(1, o.sampleRate | 0);
    this.frameSize = Math.max(1, this.channels * Math.max(1, this.bits >> 3));
    this.mode = o.mode || 'sab-ring';
    this.phase = 1.0;
    this.step = this.sourceRate / sampleRate;
    this.lastLeft = 0.0;
    this.lastRight = 0.0;
    this.generation = Atomics.load(this.ctrl, ${CTRL.GENERATION});
  }

  readU8(pos) {
    return this.pcm[pos % this.capacity];
  }

  readSample(byteOffset) {
    if (this.bits === 8) {
      return (this.readU8(byteOffset) - 128) / 128.0;
    }
    if (this.bits === 16) {
      let v = this.readU8(byteOffset) | (this.readU8(byteOffset + 1) << 8);
      if (v & 0x8000) v -= 0x10000;
      return v / 32768.0;
    }
    if (this.bits === 32) {
      const b0 = this.readU8(byteOffset);
      const b1 = this.readU8(byteOffset + 1);
      const b2 = this.readU8(byteOffset + 2);
      const b3 = this.readU8(byteOffset + 3);
      const buf = new ArrayBuffer(4);
      const u8 = new Uint8Array(buf);
      u8[0] = b0; u8[1] = b1; u8[2] = b2; u8[3] = b3;
      return new DataView(buf).getFloat32(0, true) || 0.0;
    }
    return 0.0;
  }

  consumeFrame() {
    if (Atomics.load(this.ctrl, ${CTRL.DESTROYED}) !== 0) {
      return false;
    }
    const generation = Atomics.load(this.ctrl, ${CTRL.GENERATION});
    if (generation !== this.generation) {
      this.generation = generation;
      this.phase = 1.0;
      this.lastLeft = 0.0;
      this.lastRight = 0.0;
    }
    const fill = Atomics.load(this.ctrl, ${CTRL.FILL_BYTES});
    if (fill < this.frameSize) {
      Atomics.add(this.ctrl, ${CTRL.UNDERRUNS}, 1);
      this.lastLeft = 0.0;
      this.lastRight = 0.0;
      return false;
    }

    const readPos = Atomics.load(this.ctrl, ${CTRL.READ_POS});
    const bytesPerSample = Math.max(1, this.bits >> 3);
    const left = this.readSample(readPos);
    const right = this.channels > 1 ? this.readSample(readPos + bytesPerSample) : left;
    const nextRead = (readPos + this.frameSize) % this.capacity;
    Atomics.store(this.ctrl, ${CTRL.READ_POS}, nextRead);
    Atomics.sub(this.ctrl, ${CTRL.FILL_BYTES}, this.frameSize);

    const lo = (Atomics.add(this.ctrl, ${CTRL.PLAYED_LO}, 1) + 1) >>> 0;
    if (lo === 0) Atomics.add(this.ctrl, ${CTRL.PLAYED_HI}, 1);

    this.lastLeft = left;
    this.lastRight = right;
    return true;
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    if (Atomics.load(this.ctrl, ${CTRL.DESTROYED}) !== 0) return false;
    const frames = output[0].length;
    const playing = Atomics.load(this.ctrl, ${CTRL.PLAYING}) !== 0;
    const volume = Atomics.load(this.ctrl, ${CTRL.VOLUME_X1000}) / 1000.0;
    const pan = Math.max(-1.0, Math.min(1.0, Atomics.load(this.ctrl, ${CTRL.PAN_X1000}) / 1000.0));
    const leftGain = volume * (pan > 0 ? 1.0 - pan : 1.0);
    const rightGain = volume * (pan < 0 ? 1.0 + pan : 1.0);

    for (let i = 0; i < frames; i++) {
      if (playing) {
        while (this.phase >= 1.0) {
          if (!this.consumeFrame()) break;
          this.phase -= 1.0;
        }
        this.phase += this.step;
      } else {
        this.lastLeft = 0.0;
        this.lastRight = 0.0;
      }

      const left = this.lastLeft * leftGain;
      const right = this.lastRight * rightGain;
      output[0][i] = left;
      if (output.length > 1) output[1][i] = right;
      for (let ch = 2; ch < output.length; ch++) output[ch][i] = 0.0;
    }
    return true;
  }
}
registerProcessor('${WORKLET_NAME}', KrkrDirectPCMSink);
`;
    }

    function installResumeHook() {
        if (installResumeHook.done) return;
        installResumeHook.done = true;
        const resume = function () {
            if (audioContext && audioContext.state !== 'running') {
                audioContext.resume().catch(function () {});
            }
        };
        ['pointerdown', 'mousedown', 'touchend', 'keydown'].forEach(function (name) {
            window.addEventListener(name, resume, { passive: true });
        });
    }

    function ensureContext() {
        if (!hasSharedArrayBuffer()) {
            lastError = 'shared-array-buffer-unavailable';
            return null;
        }
        const Ctor = window.AudioContext || window.webkitAudioContext;
        if (!Ctor) {
            lastError = 'audio-context-unavailable';
            return null;
        }
        if (!audioContext) {
            audioContext = new Ctor({ latencyHint: 'interactive' });
            installResumeHook();
        }
        return audioContext;
    }

    function ensureWorklet() {
        const ctx = ensureContext();
        if (!ctx) return null;
        if (!ctx.audioWorklet) {
            lastError = 'audio-worklet-unavailable';
            return null;
        }
        if (!workletPromise) {
            const blob = new Blob([workletSource()], { type: 'application/javascript' });
            const url = URL.createObjectURL(blob);
            workletPromise = ctx.audioWorklet.addModule(url).then(function () {
                workletReady = true;
                URL.revokeObjectURL(url);
            }).catch(function (e) {
                lastError = 'audio-worklet-load-failed:' + (e && e.message ? e.message : e);
                URL.revokeObjectURL(url);
                throw e;
            });
        }
        return workletPromise;
    }

    function attachWhenReady(sink) {
        const promise = ensureWorklet();
        if (!promise) {
            sink.failed = true;
            return;
        }
        promise.then(function () {
            if (sink.destroyed || sink.node) return;
            sink.node = new AudioWorkletNode(audioContext, WORKLET_NAME, {
                numberOfInputs: 0,
                numberOfOutputs: 1,
                outputChannelCount: [Math.max(1, Math.min(2, sink.channels))],
                processorOptions: {
                    ctrl: sink.ctrlSAB,
                    ctrlOffset: sink.ctrlOffset || 0,
                    pcm: sink.pcmSAB,
                    pcmOffset: sink.pcmOffset || 0,
                    capacity: sink.capacity,
                    channels: sink.channels,
                    bits: sink.bits,
                    sampleRate: sink.sampleRate,
                    mode: sink.mode || 'sab-ring'
                }
            });
            sink.node.connect(audioContext.destination);
            sink.ready = true;
            Atomics.store(sink.ctrl, CTRL.READY, 1);
        }).catch(function () {
            sink.failed = true;
            if (sink.ctrl) Atomics.store(sink.ctrl, CTRL.FAILED, 1);
        });
    }

    function writeBytes(sink, heapU8, ptr, len) {
        if (!sink || sink.failed || sink.destroyed || len <= 0) return -1;
        if (!heapU8 || typeof heapU8.subarray !== 'function') {
            lastError = 'heap-u8-unavailable';
            return -1;
        }
        const frameSize = sink.frameSize;
        len = Math.floor(len / frameSize) * frameSize;
        if (len <= 0) return Atomics.load(sink.ctrl, CTRL.FILL_BYTES);

        let srcStart = ptr;
        if (len > sink.capacity) {
            const keep = Math.floor(sink.capacity / frameSize) * frameSize;
            srcStart = ptr + len - keep;
            len = keep;
        }

        let fill = Atomics.load(sink.ctrl, CTRL.FILL_BYTES);
        let readPos = Atomics.load(sink.ctrl, CTRL.READ_POS);
        const space = sink.capacity - fill;
        if (len > space) {
            let drop = len - space;
            drop = Math.ceil(drop / frameSize) * frameSize;
            if (drop > fill) drop = fill;
            readPos = (readPos + drop) % sink.capacity;
            fill -= drop;
            Atomics.store(sink.ctrl, CTRL.READ_POS, readPos);
            Atomics.store(sink.ctrl, CTRL.FILL_BYTES, fill);
            Atomics.add(sink.ctrl, CTRL.DROPPED_BYTES, drop);
        }

        const writePos = Atomics.load(sink.ctrl, CTRL.WRITE_POS);
        const first = Math.min(len, sink.capacity - writePos);
        sink.pcmU8.set(heapU8.subarray(srcStart, srcStart + first), writePos);
        if (first < len) {
            sink.pcmU8.set(heapU8.subarray(srcStart + first, srcStart + len), 0);
        }
        Atomics.store(sink.ctrl, CTRL.WRITE_POS, (writePos + len) % sink.capacity);
        Atomics.add(sink.ctrl, CTRL.FILL_BYTES, len);
        return Atomics.load(sink.ctrl, CTRL.FILL_BYTES);
    }

    window.__krkrDirectWebAudio = {
        create: function (sampleRate, channels, bits, capacityBytes) {
            const ctx = ensureContext();
            if (!ctx) return 0;
            if (!ctx.audioWorklet) {
                lastError = 'audio-worklet-unavailable';
                return 0;
            }
            if (![8, 16, 32].includes(bits) || channels < 1 || channels > 2 || sampleRate <= 0) {
                lastError = 'unsupported-format';
                return 0;
            }
            const frameSize = channels * (bits >> 3);
            let capacity = Math.max(frameSize, capacityBytes | 0);
            capacity = Math.floor(capacity / frameSize) * frameSize;
            const minCapacity = Math.floor((sampleRate * frameSize * 2) / frameSize) * frameSize;
            if (capacity < minCapacity) capacity = minCapacity;

            const id = nextSinkId++;
            const ctrlSAB = new SharedArrayBuffer(CTRL_INTS * Int32Array.BYTES_PER_ELEMENT);
            const pcmSAB = new SharedArrayBuffer(capacity);
            const ctrl = new Int32Array(ctrlSAB);
            ctrl[CTRL.VOLUME_X1000] = 1000;
            ctrl[CTRL.PAN_X1000] = 0;
            const sink = {
                id,
                ctrlSAB,
                pcmSAB,
                ctrl,
                ctrlOffset: 0,
                pcmU8: new Uint8Array(pcmSAB),
                pcmOffset: 0,
                capacity,
                sampleRate,
                channels,
                bits,
                frameSize,
                node: null,
                ready: false,
                failed: false,
                destroyed: false
            };
            sinks.set(id, sink);
            attachWhenReady(sink);
            return id;
        },
        createWasmRing: function (id, heapU8, ctrlPtr, pcmPtr, capacityBytes, sampleRate, channels, bits) {
            const ctx = ensureContext();
            if (!ctx) return 0;
            if (!ctx.audioWorklet) {
                lastError = 'audio-worklet-unavailable';
                return 0;
            }
            if (!heapU8 || !heapU8.buffer || !hasSharedArrayBuffer()) {
                lastError = 'wasm-shared-memory-unavailable';
                return 0;
            }
            if (![8, 16, 32].includes(bits) || channels < 1 || channels > 2 || sampleRate <= 0) {
                lastError = 'unsupported-format';
                return 0;
            }
            const frameSize = channels * (bits >> 3);
            let capacity = Math.max(frameSize, capacityBytes | 0);
            capacity = Math.floor(capacity / frameSize) * frameSize;
            const ctrl = new Int32Array(heapU8.buffer, ctrlPtr, CTRL_INTS);
            const pcmU8 = new Uint8Array(heapU8.buffer, pcmPtr, capacity);
            ctrl[CTRL.READY] = 0;
            ctrl[CTRL.FAILED] = 0;
            const sink = {
                id,
                ctrlSAB: heapU8.buffer,
                pcmSAB: heapU8.buffer,
                ctrl,
                ctrlOffset: ctrlPtr,
                pcmU8,
                pcmOffset: pcmPtr,
                capacity,
                sampleRate,
                channels,
                bits,
                frameSize,
                mode: 'wasm-ring',
                node: null,
                ready: false,
                failed: false,
                destroyed: false
            };
            sinks.set(id, sink);
            attachWhenReady(sink);
            return id;
        },
        append: function (id, heapU8, ptr, len) {
            return writeBytes(sinks.get(id), heapU8, ptr, len);
        },
        play: function (id) {
            const sink = sinks.get(id);
            if (!sink || sink.failed || sink.destroyed) return;
            Atomics.store(sink.ctrl, CTRL.PLAYING, 1);
            if (audioContext && audioContext.state !== 'running') {
                audioContext.resume().catch(function () {});
            }
        },
        pause: function (id) {
            const sink = sinks.get(id);
            if (sink) Atomics.store(sink.ctrl, CTRL.PLAYING, 0);
        },
        reset: function (id, resetCounters) {
            const sink = sinks.get(id);
            if (!sink) return;
            Atomics.store(sink.ctrl, CTRL.PLAYING, 0);
            Atomics.store(sink.ctrl, CTRL.WRITE_POS, 0);
            Atomics.store(sink.ctrl, CTRL.READ_POS, 0);
            Atomics.store(sink.ctrl, CTRL.FILL_BYTES, 0);
            Atomics.add(sink.ctrl, CTRL.GENERATION, 1);
            if (resetCounters) {
                Atomics.store(sink.ctrl, CTRL.UNDERRUNS, 0);
                Atomics.store(sink.ctrl, CTRL.DROPPED_BYTES, 0);
                Atomics.store(sink.ctrl, CTRL.PLAYED_LO, 0);
                Atomics.store(sink.ctrl, CTRL.PLAYED_HI, 0);
            }
        },
        setParams: function (id, volume, pan) {
            const sink = sinks.get(id);
            if (!sink) return;
            Atomics.store(sink.ctrl, CTRL.VOLUME_X1000, Math.round(volume * 1000));
            Atomics.store(sink.ctrl, CTRL.PAN_X1000, Math.round(Math.max(-1, Math.min(1, pan)) * 1000));
        },
        destroy: function (id) {
            const sink = sinks.get(id);
            if (!sink) return;
            sink.destroyed = true;
            if (sink.ctrl) {
                Atomics.store(sink.ctrl, CTRL.DESTROYED, 1);
                Atomics.store(sink.ctrl, CTRL.PLAYING, 0);
                Atomics.add(sink.ctrl, CTRL.GENERATION, 1);
            }
            if (sink.node) {
                try { sink.node.disconnect(); } catch (e) {}
            }
            sinks.delete(id);
        },
        stat: function (id, code) {
            const sink = sinks.get(id);
            if (!sink) return -1;
            switch (code | 0) {
                case 1: return Atomics.load(sink.ctrl, CTRL.FILL_BYTES);
                case 2: return sink.capacity - Atomics.load(sink.ctrl, CTRL.FILL_BYTES);
                case 3: return Atomics.load(sink.ctrl, CTRL.DROPPED_BYTES);
                case 4: return Atomics.load(sink.ctrl, CTRL.UNDERRUNS);
                case 5: return Atomics.load(sink.ctrl, CTRL.PLAYED_LO);
                case 6: return Atomics.load(sink.ctrl, CTRL.PLAYED_HI);
                case 7: return sink.ready ? 1 : 0;
                case 8: return sink.failed ? 1 : 0;
                default: return -1;
            }
        },
        lastError: function () {
            return lastError || '';
        },
        preload: function () {
            ensureWorklet();
        }
    };

    try {
        window.__krkrDirectWebAudio.preload();
    } catch (e) {
        lastError = 'preload-failed:' + (e && e.message ? e.message : e);
    }
})();
