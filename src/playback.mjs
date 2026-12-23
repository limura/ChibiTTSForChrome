import { splitText } from './text-chunks.mjs';

function pcmWave(audio, sampleRate) {
  const header = new DataView(new ArrayBuffer(44));
  header.setUint32(0, 0x52494646); // RIFF
  header.setUint32(4, audio.byteLength + 36, true);
  header.setUint32(8, 0x57415645); // WAVE
  header.setUint32(12, 0x666d7420); // fmt
  header.setUint32(16, 16, true);
  header.setUint16(20, 3, true); // IEEE float
  header.setUint16(22, 1, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * Float32Array.BYTES_PER_ELEMENT, true);
  header.setUint16(32, Float32Array.BYTES_PER_ELEMENT, true);
  header.setUint16(34, 32, true);
  header.setUint32(36, 0x64617461); // data
  header.setUint32(40, audio.byteLength, true);
  return new Blob([header, audio], { type: 'audio/wav' });
}

export class Playback {
  #worker;
  #audio;
  #request = 0;
  #modelId;
  #pending;
  #finishSource;
  #resumeSource;
  #paused = false;
  #releasePause;
  #status = { state: 'idle' };

  async handle({ type, text, voice, modelId, rate, volume, stream, recover, allowEmpty, onBoundary, onEnd, onError }) {
    switch (type) {
      case 'speak':
        this.#speak({ text, voice, modelId, rate, volume, stream, recover, allowEmpty, onBoundary, onEnd, onError });
        break;
      case 'stop':
        this.#stop('stopped');
        break;
      case 'pause':
        if (this.#status.state === 'playing' || this.#status.state === 'synthesizing') {
          this.#paused = true;
          this.#audio.pause();
        }
        break;
      case 'resume':
        if (this.#paused) {
          this.#paused = false;
          this.#releasePause?.();
          this.#resumeSource?.();
        }
        break;
      case 'unload':
        if (modelId && this.#modelId === modelId) {
          this.#stop('stopped');
          this.#releaseWorker();
        }
        break;
      case 'status':
        break;
      default:
        throw new Error('不明な操作です。');
    }
    return {
      ...this.#status, ...(this.#paused && { state: 'paused' }),
    };
  }

  #stop(state) {
    const previousState = this.#status.state;
    this.#request++;
    this.#paused = false;
    this.#releasePause?.();
    this.#finishSource?.();
    if (this.#pending) this.#releaseWorker();
    this.#status = { state, previousState };
  }

  #releaseWorker() {
    this.#worker?.terminate();
    this.#worker = undefined;
    this.#modelId = undefined;
    this.#pending?.resolve(null);
    this.#pending = undefined;
  }

  #synthesize(chunk, options) {
    if (!this.#worker) {
      this.#worker = new Worker(new URL('./synthesis-worker.mjs', import.meta.url), { type: 'module' });
      this.#worker.onmessage = ({ data }) => {
        const pending = this.#pending;
        if (pending?.id !== data.id) return;
        this.#pending = undefined;
        pending.resolve(data);
      };
      this.#worker.onerror = event => {
        const pending = this.#pending;
        this.#pending = undefined;
        this.#releaseWorker();
        pending?.resolve({ error: event.message });
      };
    }
    const id = this.#request;
    this.#modelId = options.modelId;
    return new Promise(resolve => {
      this.#pending = { id, resolve };
      this.#worker.postMessage({
        id, text: chunk.text, voice: options.voice, modelId: options.modelId, recover: options.recover,
      });
    });
  }

  #speak(options) {
    if (!options.text?.trim()) throw new Error('読み上げる文章を入力してください。');
    this.#stop('idle');
    const id = this.#request;
    this.#status = { state: 'synthesizing' };
    if (!this.#audio) {
      this.#audio = new Audio();
      this.#audio.preservesPitch = true;
    }
    const volume = Number(options.volume ?? 1);
    options.volume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
    const rate = Number(options.rate ?? 1);
    options.rate = Number.isFinite(rate) && rate > 0 ? Math.min(10, rate) : 1;
    this.#run(id, options).catch(error => {
      if (id !== this.#request) return;
      this.#stop('error');
      this.#status.error = error.message;
      options.onError?.(error.message);
    });
  }

  async #run(id, options) {
    const chunks = options.stream
      ? splitText(options.text,120,{skipUnpronounceable:options.recover})
      : [{ text: options.text.trim(), index: 0 }][Symbol.iterator]();
    let chunk = chunks.next();
    if (chunk.done) {
      if (options.recover && options.allowEmpty) {
        this.#status = { state: 'ended' };
        options.onEnd?.();
        return;
      }
      throw new Error('chibi-tts reads Japanese sentences only.');
    }
    let played = false;
    let pending = this.#synthesize(chunk.value, options);
    while (!chunk.done) {
      this.#status = { state: 'synthesizing' };
      const result = await pending;
      if (id !== this.#request) return;
      if (result.error) throw new Error(result.error);
      const next = chunks.next();
      if (!next.done) pending = this.#synthesize(next.value, options);
      await this.#play(id, result, chunk.value, options);
      if (id !== this.#request) return;
      if (!result.skipped) played = true;
      chunk = next;
    }
    if (!played && !(options.recover && options.allowEmpty)) throw new Error('chibi-tts reads Japanese sentences only.');
    this.#status = { ...this.#status, state: 'ended' };
    options.onEnd?.();
  }

  async #play(id, { audio, sampleRate, synthesisMs, skipped }, { index, text }, { rate, volume, onBoundary }) {
    if (!skipped && !audio.length) throw new Error('音声サンプルが空か無効です。');
    while (this.#paused && id === this.#request) {
      await new Promise(resolve => { this.#releasePause = resolve; });
      this.#releasePause = undefined;
    }
    if (id !== this.#request) return;
    if (skipped === true && !audio.length) return;
    // Worker から所有権を受け取った PCM に音量を適用する。
    let pcmPeak = 0;
    for (let i = 0; i < audio.length; i++) {
      if (!Number.isFinite(audio[i])) throw new Error('音声サンプルが空か無効です。');
      audio[i] *= volume;
      pcmPeak = Math.max(pcmPeak, Math.abs(audio[i]));
    }
    const player = this.#audio;
    const url = URL.createObjectURL(pcmWave(audio, sampleRate));
    const pcmDuration = audio.length / sampleRate;
    await new Promise((resolve, reject) => {
      let lastOffset = 0;
      const finish = error => {
        if (this.#finishSource !== finish) return;
        this.#finishSource = undefined;
        this.#resumeSource = undefined;
        player.onplaying = player.ontimeupdate = player.onended = player.onerror = null;
        player.pause();
        player.removeAttribute('src');
        player.load();
        URL.revokeObjectURL(url);
        if (error) reject(error);
        else resolve();
      };
      this.#finishSource = finish;
      this.#resumeSource = () => player.play().catch(error => {
        if (error.name !== 'AbortError') finish(error);
      });
      player.onended = () => finish();
      player.onerror = () => finish(new Error(player.error?.message || '音声を再生できませんでした。'));
      player.onplaying = () => {
        if (this.#paused) return;
        player.onplaying = null;
        this.#status = {
          state: 'playing', sampleRate, duration: pcmDuration / player.playbackRate, pcmDuration, pcmPeak,
          playbackRate: player.playbackRate, preservesPitch: player.preservesPitch, synthesisMs, charIndex: index,
        };
        if (onBoundary) {
          onBoundary(index);
          player.ontimeupdate = () => {
            if (this.#paused || player.paused || player.ended) return;
            // currentTime は再生速度を反映したメディア上の位置。本文側の文字位置は UTF-16。
            let offset = Math.min(text.length - 1, Math.floor(player.currentTime / pcmDuration * text.length));
            const code = text.charCodeAt(offset);
            if (code >= 0xdc00 && code <= 0xdfff) offset--;
            if (offset <= lastOffset) return;
            lastOffset = offset;
            this.#status.charIndex = index + offset;
            onBoundary(index + offset);
          };
        }
      };
      try {
        player.defaultPlaybackRate = rate;
        player.src = url;
        player.playbackRate = rate;
        this.#resumeSource();
      } catch (error) {
        finish(error);
      }
    });
  }
}
