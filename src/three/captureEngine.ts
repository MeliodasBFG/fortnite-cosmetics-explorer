import * as THREE from 'three';

export interface PngCaptureOptions {
  transparent?: boolean;
  scale?: number; // 1 = current size, 2 = 2x / up to 4K
  hideObjects?: Array<THREE.Object3D | null | undefined>;
}

export interface StudioCaptureHandle {
  capturePngDataUrl: (options?: PngCaptureOptions) => string | null;
  getCanvas: () => HTMLCanvasElement | null;
}

/**
 * Global event dispatched whenever foreground cosmetic/emote audio starts playing,
 * so the background Lobby Music Mini-Player automatically pauses without overlap.
 */
export function notifyForegroundAudioStart(sourceId = 'foreground'): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('fn-foreground-audio-start', { detail: { sourceId } })
  );
}

/**
 * Renders a crisp high-resolution PNG (up to 4K, optional transparent alpha backdrop)
 * from an active Three.js WebGLRenderer and immediately restores viewport & scene state.
 */
export function captureThreePngDataUrl(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  options?: PngCaptureOptions
): string | null {
  try {
    const transparent = Boolean(options?.transparent);
    const scale = Math.min(3, Math.max(1, options?.scale ?? 2));

    const prevBg = scene.background;
    const prevClearColor = new THREE.Color();
    renderer.getClearColor(prevClearColor);
    const prevClearAlpha = renderer.getClearAlpha();
    const prevSize = new THREE.Vector2();
    renderer.getSize(prevSize);
    const prevRatio = renderer.getPixelRatio();

    const prevVis: Array<{ obj: THREE.Object3D; vis: boolean }> = [];
    if (transparent && options?.hideObjects) {
      for (const o of options.hideObjects) {
        if (o) {
          prevVis.push({ obj: o, vis: o.visible });
          o.visible = false;
        }
      }
    }

    // Target crisp 2x resolution, safely capped to 3840x2160 (4K)
    const targetW = Math.min(3840, Math.max(640, Math.round(prevSize.x * scale)));
    const targetH = Math.min(2160, Math.max(360, Math.round(prevSize.y * scale)));

    if (transparent) {
      scene.background = null;
      renderer.setClearColor(0x000000, 0);
    }

    renderer.setPixelRatio(1);
    renderer.setSize(targetW, targetH, false);
    camera.aspect = targetW / targetH;
    camera.updateProjectionMatrix();

    renderer.render(scene, camera);
    const dataUrl = renderer.domElement.toDataURL('image/png');

    // Restore original interactive viewport immediately
    scene.background = prevBg;
    renderer.setClearColor(prevClearColor, prevClearAlpha);
    for (const item of prevVis) {
      item.obj.visible = item.vis;
    }
    renderer.setPixelRatio(prevRatio);
    renderer.setSize(prevSize.x, prevSize.y, false);
    camera.aspect = Math.max(1, prevSize.x) / Math.max(1, prevSize.y);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);

    return dataUrl;
  } catch {
    return null;
  }
}

// WeakMap prevents calling createMediaElementSource() more than once per <audio> element
const audioCaptureRegistry = new WeakMap<
  HTMLAudioElement,
  {
    ctx: AudioContext;
    dest: MediaStreamAudioDestinationNode;
  }
>();

export function getAudioElementCaptureStream(
  audioEl: HTMLAudioElement | null | undefined
): MediaStream | null {
  if (!audioEl || typeof window === 'undefined') return null;
  try {
    let entry = audioCaptureRegistry.get(audioEl);
    if (!entry) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaElementSource(audioEl);
      const dest = ctx.createMediaStreamDestination();
      // Keep speaker output live while simultaneously tapping stream for MediaRecorder
      source.connect(ctx.destination);
      source.connect(dest);
      entry = { ctx, dest };
      audioCaptureRegistry.set(audioEl, entry);
    }
    if (entry.ctx.state === 'suspended') {
      void entry.ctx.resume();
    }
    return entry.dest.stream;
  } catch {
    return null;
  }
}

export interface RecordedVideoOutput {
  blob: Blob;
  base64: string;
  mimeType: string;
  nativeFormat: 'mp4' | 'webm';
  durationSec: number;
  hasAudio: boolean;
}

export function pickSupportedRecorderMime(preferMp4: boolean): {
  mimeType: string;
  nativeFormat: 'mp4' | 'webm';
} {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('MediaRecorder no está disponible en este WebView.');
  }
  const mp4Candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4',
  ];
  const webmCandidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm',
  ];
  const list = preferMp4 ? [...mp4Candidates, ...webmCandidates] : [...webmCandidates, ...mp4Candidates];
  for (const mime of list) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return {
        mimeType: mime,
        nativeFormat: mime.startsWith('video/mp4') ? 'mp4' : 'webm',
      };
    }
  }
  return { mimeType: 'video/webm', nativeFormat: 'webm' };
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(''));
}

export class StudioCanvasRecorder {
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private mimeType = 'video/webm';
  private nativeFormat: 'mp4' | 'webm' = 'webm';
  private hasAudio = false;
  private combinedStream: MediaStream | null = null;

  start(
    canvas: HTMLCanvasElement,
    options?: {
      fps?: number;
      audioElement?: HTMLAudioElement | null;
      preferMp4?: boolean;
    }
  ): void {
    if (this.recorder && this.recorder.state === 'recording') return;

    const fps = options?.fps ?? 60;
    const videoStream = canvas.captureStream(fps);
    const tracks: MediaStreamTrack[] = [...videoStream.getVideoTracks()];

    const audioStream = getAudioElementCaptureStream(options?.audioElement);
    if (audioStream && audioStream.getAudioTracks().length > 0) {
      tracks.push(...audioStream.getAudioTracks());
      this.hasAudio = true;
    } else {
      this.hasAudio = false;
    }

    this.combinedStream = new MediaStream(tracks);
    const chosen = pickSupportedRecorderMime(Boolean(options?.preferMp4));
    this.mimeType = chosen.mimeType;
    this.nativeFormat = chosen.nativeFormat;
    this.chunks = [];
    this.startedAt = performance.now();

    this.recorder = new MediaRecorder(this.combinedStream, {
      mimeType: this.mimeType,
      videoBitsPerSecond: 10_000_000,
      audioBitsPerSecond: 192_000,
    });
    this.recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };
    this.recorder.start(200);
  }

  async stop(): Promise<RecordedVideoOutput> {
    const rec = this.recorder;
    if (!rec) {
      throw new Error('No hay grabación activa.');
    }
    return new Promise<RecordedVideoOutput>((resolve, reject) => {
      rec.onstop = async () => {
        try {
          const durationSec = Math.max(0.1, (performance.now() - this.startedAt) / 1000);
          const blob = new Blob(this.chunks, { type: this.mimeType });
          const base64 = await blobToBase64(blob);
          this.cleanup();
          resolve({
            blob,
            base64,
            mimeType: this.mimeType,
            nativeFormat: this.nativeFormat,
            durationSec,
            hasAudio: this.hasAudio,
          });
        } catch (err) {
          this.cleanup();
          reject(err);
        }
      };
      rec.onerror = (ev) => {
        this.cleanup();
        reject(new Error(`Error de grabación MediaRecorder: ${String(ev)}`));
      };
      if (rec.state !== 'inactive') {
        rec.stop();
      } else {
        rec.onstop(new Event('stop'));
      }
    });
  }

  private cleanup(): void {
    if (this.combinedStream) {
      for (const t of this.combinedStream.getVideoTracks()) {
        t.stop();
      }
    }
    this.combinedStream = null;
    this.recorder = null;
    this.chunks = [];
  }
}
