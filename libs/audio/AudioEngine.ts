import { EQ_BANDS } from "@/hooks/stores/useEqualizerStore";

/**
 * オーディオ要素とWeb Audio APIノードを管理するシングルトン
 * Reactのライフサイクル外で永続化し、ページ遷移でも再生を継続する
 *
 * パフォーマンス最適化:
 * - 初期化時は最小グラフ (gainNode -> analyser -> destination) のみ構築
 * - sourceNode は attachWebAudio() 時に接続（ローカル / CORS 対策を維持）
 * - EQ・各種エフェクト・Convolver・LFO は有効化時に遅延生成＆動的接続
 * - 無効化時はフェードアウト完了後にバイパス＆停止（LFO は stop() + disconnect()）
 * - 一時停止継続時は AudioContext.suspend() でアイドル CPU 消費を抑制
 */
class AudioEngine {
  private static instance: AudioEngine | null = null;
  public static readonly SUSPEND_DELAY_MS = 5000;
  private static readonly BYPASS_DELAY_MS = 350;
  public static readonly REVERB_BYPASS_DELAY_MS = 3200;

  // Audio要素
  public audio: HTMLAudioElement | null = null;

  // Web Audio API ノード
  public context: AudioContext | null = null;
  public sourceNode: MediaElementAudioSourceNode | null = null;
  public filters: BiquadFilterNode[] = [];
  public gainNode: GainNode | null = null;
  public reverbGainNode: GainNode | null = null;
  public convolver: ConvolverNode | null = null;
  public spatialFilter: BiquadFilterNode | null = null;

  // 8D Audio ノード
  public stereoPanner: StereoPannerNode | null = null;
  private lfoOscillator: OscillatorNode | null = null;
  private lfoGain: GainNode | null = null;

  // Retro ノード
  public retroLowPass: BiquadFilterNode | null = null;
  public retroHighPass: BiquadFilterNode | null = null;
  public distortionNode: WaveShaperNode | null = null;

  // Bass Boost ノード
  public bassBoostFilter: BiquadFilterNode | null = null;

  // Analyser ノード（ビジュアライザー用）
  public analyser: AnalyserNode | null = null;

  // 内部アクティブ / 接続状態
  private isEqualizerActive = false;
  private isSpatialActive = false;
  private isSpatialConnected = false;
  private isSlowedReverbActive = false;
  private is8DAudioActive = false;
  private is8DConnected = false;
  private isRetroActive = false;
  private isRetroConnected = false;
  private isBassBoostActive = false;
  private isBassBoostConnected = false;
  private isReverbConnected = false;
  private isReverbInternalConnected = false;

  // タイマー・キャッシュ
  private spatialBypassTimer: ReturnType<typeof setTimeout> | null = null;
  private lfoStopTimer: ReturnType<typeof setTimeout> | null = null;
  private retroBypassTimer: ReturnType<typeof setTimeout> | null = null;
  private bassBoostBypassTimer: ReturnType<typeof setTimeout> | null = null;
  private reverbDisconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private suspendTimer: ReturnType<typeof setTimeout> | null = null;
  private distortionCurveCache: Float32Array<ArrayBuffer> | null = null;

  // 動的グラフ差分判定用
  private connectedChainNodes: AudioNode[] = [];
  private connectedReverbSource: AudioNode | null = null;
  private isGraphBuilt = false;

  // 状態管理
  public currentSongId: string | null = null;
  public isInitialized = false;
  /** MediaElementSource を audio に接続済みか（一度付けると外せない） */
  private webAudioAttached = false;
  private initListeners = new Set<() => void>();

  private constructor() {
    // ブラウザ環境でのみ audio 要素を作成
    if (typeof window !== "undefined") {
      this.audio = new Audio();
    }
  }

  public static getInstance(): AudioEngine {
    if (!AudioEngine.instance) {
      AudioEngine.instance = new AudioEngine();
    }
    return AudioEngine.instance;
  }

  public subscribeInitialized(listener: () => void): () => void {
    this.initListeners.add(listener);
    if (this.isInitialized) {
      listener();
    }
    return () => {
      this.initListeners.delete(listener);
    };
  }

  private clearTimer(timer: ReturnType<typeof setTimeout> | null): null {
    if (timer !== null) {
      clearTimeout(timer);
    }
    return null;
  }

  private clearAllTimers(): void {
    this.spatialBypassTimer = this.clearTimer(this.spatialBypassTimer);
    this.lfoStopTimer = this.clearTimer(this.lfoStopTimer);
    this.retroBypassTimer = this.clearTimer(this.retroBypassTimer);
    this.bassBoostBypassTimer = this.clearTimer(this.bassBoostBypassTimer);
    this.reverbDisconnectTimer = this.clearTimer(this.reverbDisconnectTimer);
    this.suspendTimer = this.clearTimer(this.suspendTimer);
  }

  private rampParam(
    param: AudioParam,
    value: number,
    duration: number,
    type: "linear" | "exponential" = "linear"
  ): void {
    if (!this.context) return;
    const now = this.context.currentTime;
    const safeCurrent =
      type === "exponential" ? Math.max(param.value, 0.0001) : param.value;
    param.cancelScheduledValues(now);
    param.setValueAtTime(safeCurrent, now);
    if (type === "exponential") {
      param.exponentialRampToValueAtTime(Math.max(value, 0.0001), now + duration);
    } else {
      param.linearRampToValueAtTime(value, now + duration);
    }
  }

  private resetParam(param: AudioParam, value: number): void {
    const now = this.context?.currentTime || 0;
    param.cancelScheduledValues(now);
    param.setValueAtTime(value, now);
    param.value = value;
  }

  /**
   * Web Audio API グラフを最小構成で初期化
   * gainNode -> analyser -> destination
   *
   * 注意: MediaElementSource はここでは張らない。
   * 再生対象が決まった attachWebAudio() で張る。
   */
  public initialize(): void {
    if (!this.audio || this.isInitialized) return;

    try {
      this.context = new AudioContext();

      // マスターゲインノードのみ作成
      this.gainNode = this.context.createGain();
      this.gainNode.gain.value = 1;

      // Analyser ノード（ビジュアライザー用）は常時維持
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.8;

      this.gainNode.connect(this.analyser);
      this.analyser.connect(this.context.destination);

      this.isGraphBuilt = false;
      this.connectedChainNodes = [];
      this.connectedReverbSource = null;

      this.isInitialized = true;
      this.initListeners.forEach((listener) => listener());
    } catch (error) {
      console.error("[AudioEngine] Initialization failed:", error);
    }
  }

  /**
   * MediaElementSource を張り Web Audio 経由にする（ローカル / オンライン共通）
   *
   * 前提: audio は crossOrigin を設定し、配信側が CORS を返す必要がある。
   * CORS なしで張ると media が tainted になり、再生は進むが無音になる。
   */
  public attachWebAudio(): void {
    if (this.webAudioAttached) return;
    if (!this.audio || !this.context || !this.gainNode) return;

    try {
      this.sourceNode = this.context.createMediaElementSource(this.audio);
      this.webAudioAttached = true;
      this.isGraphBuilt = false;
      this.rebuildAudioGraph();
    } catch (e) {
      console.error("[AudioEngine] attachWebAudio failed:", e);
    }
  }

  private rebuildAudioGraph(): void {
    if (!this.context || !this.sourceNode || !this.gainNode) return;

    const nextChain: AudioNode[] = [];
    if (this.isEqualizerActive && this.filters.length > 0) {
      nextChain.push(...this.filters);
    }
    if (this.isSpatialConnected && this.spatialFilter) {
      nextChain.push(this.spatialFilter);
    }
    if (this.is8DConnected && this.stereoPanner) {
      nextChain.push(this.stereoPanner);
    }
    if (
      this.isRetroConnected &&
      this.retroHighPass &&
      this.retroLowPass &&
      this.distortionNode
    ) {
      nextChain.push(
        this.retroHighPass,
        this.retroLowPass,
        this.distortionNode
      );
    }
    if (this.isBassBoostConnected && this.bassBoostFilter) {
      nextChain.push(this.bassBoostFilter);
    }

    const nextReverbEnabled =
      this.isReverbConnected &&
      Boolean(this.reverbGainNode) &&
      Boolean(this.convolver);
    const nextReverbSource = nextReverbEnabled
      ? (nextChain[nextChain.length - 1] ?? this.sourceNode)
      : null;

    const isSameChain =
      this.isGraphBuilt &&
      nextChain.length === this.connectedChainNodes.length &&
      nextChain.every((node, i) => node === this.connectedChainNodes[i]);
    const isSameReverb = nextReverbSource === this.connectedReverbSource;

    if (isSameChain && isSameReverb) return;

    // 前回の接続を切断
    this.sourceNode.disconnect();
    this.connectedChainNodes.forEach((node) => node.disconnect());

    if (!nextReverbEnabled && this.isReverbInternalConnected) {
      this.reverbGainNode?.disconnect();
      this.convolver?.disconnect();
      this.isReverbInternalConnected = false;
    }

    // メイン経路を直列接続
    let currentNode: AudioNode = this.sourceNode;
    for (const node of nextChain) {
      currentNode.connect(node);
      currentNode = node;
    }
    currentNode.connect(this.gainNode);

    // リバーブ経路（必要時のみ並列接続）
    if (nextReverbEnabled && this.reverbGainNode && this.convolver) {
      currentNode.connect(this.reverbGainNode);
      if (!this.isReverbInternalConnected) {
        this.reverbGainNode.connect(this.convolver);
        this.convolver.connect(this.gainNode);
        this.isReverbInternalConnected = true;
      }
    }

    this.connectedChainNodes = nextChain;
    this.connectedReverbSource = nextReverbSource;
    this.isGraphBuilt = true;
  }

  private ensureEqualizerNodes(): void {
    if (!this.context || this.filters.length > 0) return;

    this.filters = EQ_BANDS.map((band, index) => {
      const filter = this.context!.createBiquadFilter();
      if (index === 0) {
        filter.type = "lowshelf";
      } else if (index === EQ_BANDS.length - 1) {
        filter.type = "highshelf";
      } else {
        filter.type = "peaking";
        filter.Q.value = 1.4;
      }
      filter.frequency.value = band.freq;
      filter.gain.value = 0;
      return filter;
    });
  }

  private ensureSpatialNode(): void {
    if (!this.context || this.spatialFilter) return;

    this.spatialFilter = this.context.createBiquadFilter();
    this.spatialFilter.type = "lowpass";
    this.spatialFilter.frequency.value = 22050;
    this.spatialFilter.Q.value = 1.0;
  }

  private ensureReverbNodes(): void {
    if (!this.context || (this.reverbGainNode && this.convolver)) return;

    this.reverbGainNode = this.context.createGain();
    this.reverbGainNode.gain.value = 0;
    this.convolver = this.context.createConvolver();
    this.setupImpulseResponse();
  }

  private ensure8DNodes(rotationPeriod: number): void {
    if (!this.context) return;

    if (!this.stereoPanner) {
      this.stereoPanner = this.context.createStereoPanner();
      this.stereoPanner.pan.value = 0;
    }

    if (!this.lfoGain) {
      this.lfoGain = this.context.createGain();
      this.lfoGain.gain.value = 0;
      this.lfoGain.connect(this.stereoPanner.pan);
    }

    if (!this.lfoOscillator) {
      this.lfoOscillator = this.context.createOscillator();
      this.lfoOscillator.type = "sine";
      this.lfoOscillator.frequency.value = 1 / rotationPeriod;
      this.lfoOscillator.connect(this.lfoGain);
      this.lfoOscillator.start();
    }
  }

  private stopLfoOscillator(): void {
    if (!this.lfoOscillator) return;
    try {
      this.lfoOscillator.stop();
    } catch {
      // already stopped
    }
    this.lfoOscillator.disconnect();
    this.lfoOscillator = null;
  }

  private ensureRetroNodes(): void {
    if (
      !this.context ||
      (this.retroHighPass && this.retroLowPass && this.distortionNode)
    ) {
      return;
    }

    this.retroHighPass = this.context.createBiquadFilter();
    this.retroHighPass.type = "highpass";
    this.retroHighPass.frequency.value = 10;
    this.retroHighPass.Q.value = 0.5;

    this.retroLowPass = this.context.createBiquadFilter();
    this.retroLowPass.type = "lowpass";
    this.retroLowPass.frequency.value = 22050;
    this.retroLowPass.Q.value = 0.5;

    this.distortionNode = this.context.createWaveShaper();
    this.distortionNode.oversample = "4x";
  }

  private ensureBassBoostNode(): void {
    if (!this.context || this.bassBoostFilter) return;

    this.bassBoostFilter = this.context.createBiquadFilter();
    this.bassBoostFilter.type = "lowshelf";
    this.bassBoostFilter.frequency.value = 100;
    this.bassBoostFilter.gain.value = 0;
  }

  private setupImpulseResponse(): void {
    if (!this.context || !this.convolver) return;

    const sampleRate = this.context.sampleRate;
    const length = sampleRate * 3;
    const impulse = this.context.createBuffer(2, length, sampleRate);
    const left = impulse.getChannelData(0);
    const right = impulse.getChannelData(1);

    for (let i = 0; i < length; i++) {
      const decay = Math.pow((length - i) / length, 2);
      left[i] = (Math.random() * 2 - 1) * decay;
      right[i] = (Math.random() * 2 - 1) * decay;
    }

    this.convolver.buffer = impulse;
  }

  /**
   * ディストーションカーブを生成（キャッシュして再利用）
   */
  private makeDistortionCurve(amount: number): Float32Array<ArrayBuffer> {
    if (this.distortionCurveCache && amount === 10) {
      return this.distortionCurveCache;
    }

    const k = typeof amount === "number" ? amount : 50;
    const n_samples = 44100;
    // WaveShaperNode expects a Float32Array backed by an ArrayBuffer.
    const curve = new Float32Array(
      new ArrayBuffer(n_samples * Float32Array.BYTES_PER_ELEMENT)
    );
    const deg = Math.PI / 180;

    for (let i = 0; i < n_samples; ++i) {
      const x = (i * 2) / n_samples - 1;
      curve[i] = ((3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x));
    }

    if (amount === 10) {
      this.distortionCurveCache = curve;
    }
    return curve;
  }

  /**
   * AudioContextをresumeする（予約済み suspend は即座に解除）
   */
  public async resumeContext(): Promise<void> {
    this.cancelScheduledSuspend();
    if (this.context && this.context.state === "suspended") {
      await this.context.resume();
    }
  }

  /**
   * AudioContextをsuspendする（アイドル時のCPU・バッテリー消費抑制）
   */
  public async suspendContext(): Promise<void> {
    this.cancelScheduledSuspend();
    if (this.context && this.context.state === "running") {
      try {
        await this.context.suspend();
      } catch {
        // close 競合や状態遷移エラーによる Unhandled Rejection を防止
      }
    }
  }

  /**
   * 一定時間の一時停止継続後に AudioContext を suspend する予約を入れる
   */
  public scheduleSuspend(delayMs = AudioEngine.SUSPEND_DELAY_MS): void {
    this.cancelScheduledSuspend();
    if (!this.context || this.context.state !== "running") return;

    this.suspendTimer = setTimeout(() => {
      this.suspendTimer = null;
      if (this.audio?.paused !== false) {
        void this.suspendContext();
      }
    }, delayMs);
  }

  /**
   * 予約中の suspend をキャンセルする（曲切替・再生再開時）
   */
  public cancelScheduledSuspend(): void {
    this.suspendTimer = this.clearTimer(this.suspendTimer);
  }

  /**
   * 6バンドイコライザーの設定を適用（全0またはOFF時は動的バイパス）
   */
  public setEqualizer(enabled: boolean, gains: number[]): void {
    if (!this.context) return;

    const hasActiveGain = enabled && gains.some((gain) => gain !== 0);
    if (hasActiveGain) {
      this.ensureEqualizerNodes();
      this.filters.forEach((filter, index) => {
        filter.gain.value = gains[index] ?? 0;
      });
      this.isEqualizerActive = true;
      this.rebuildAudioGraph();
      return;
    }

    if (this.filters.length > 0) {
      this.filters.forEach((filter) => {
        filter.gain.value = 0;
      });
    }

    if (this.isEqualizerActive) {
      this.isEqualizerActive = false;
      this.rebuildAudioGraph();
    }
  }

  /**
   * リバーブ量 (Wet/Dry の Wet成分) を設定 (0.0 - 2.0)
   * 初回有効化時のみ Convolver と 3 秒インパルス応答を生成し、0 で遅延切断する
   */
  public setReverbGain(value: number): void {
    const clamped = Math.max(0, Math.min(value, 2.0));

    if (clamped > 0) {
      if (!this.context) return;
      this.reverbDisconnectTimer = this.clearTimer(this.reverbDisconnectTimer);
      this.ensureReverbNodes();
      if (this.reverbGainNode) {
        this.reverbGainNode.gain.value = clamped;
      }
      this.isReverbConnected = true;
      this.rebuildAudioGraph();
      return;
    }

    if (this.reverbGainNode) {
      this.reverbGainNode.gain.value = 0;
    }

    if (this.isReverbConnected) {
      this.reverbDisconnectTimer = this.clearTimer(this.reverbDisconnectTimer);
      this.reverbDisconnectTimer = setTimeout(() => {
        this.reverbDisconnectTimer = null;
        if (
          !this.isSpatialActive &&
          !this.isSlowedReverbActive &&
          (this.reverbGainNode?.gain.value ?? 0) === 0
        ) {
          this.isReverbConnected = false;
          this.rebuildAudioGraph();
        }
      }, AudioEngine.REVERB_BYPASS_DELAY_MS);
    }
  }

  /**
   * 現在のアクティブなモードに基づいてリバーブゲインを更新
   * 優先度: Spatial > SlowedReverb
   */
  private updateReverbState(): void {
    if (this.isSpatialActive) {
      this.setReverbGain(0.8);
    } else if (this.isSlowedReverbActive) {
      this.setReverbGain(0.6);
    } else {
      this.setReverbGain(0);
    }
  }

  /**
   * 空間オーディオ（Spatial Mode）の有効/無効切り替え
   */
  public setSpatialMode(enabled: boolean): void {
    if (!this.context) return;

    this.isSpatialActive = enabled;

    if (enabled) {
      this.spatialBypassTimer = this.clearTimer(this.spatialBypassTimer);
      this.ensureSpatialNode();
      this.isSpatialConnected = true;
      this.rebuildAudioGraph();
      if (this.spatialFilter) {
        this.rampParam(this.spatialFilter.frequency, 800, 0.2, "exponential");
      }
    } else if (this.spatialFilter && this.isSpatialConnected) {
      this.rampParam(this.spatialFilter.frequency, 22050, 0.2, "exponential");
      this.spatialBypassTimer = this.clearTimer(this.spatialBypassTimer);
      this.spatialBypassTimer = setTimeout(() => {
        this.spatialBypassTimer = null;
        if (!this.isSpatialActive) {
          if (this.spatialFilter) {
            this.resetParam(this.spatialFilter.frequency, 22050);
          }
          this.isSpatialConnected = false;
          this.rebuildAudioGraph();
        }
      }, AudioEngine.BYPASS_DELAY_MS);
    }

    this.updateReverbState();
  }

  /**
   * 低速+リバーブモードの設定
   */
  public setSlowedReverbMode(enabled: boolean): void {
    this.isSlowedReverbActive = enabled;
    this.updateReverbState();
  }

  /**
   * ピッチ補正（preservesPitch）の設定
   */
  public setPreservesPitch(preserve: boolean): void {
    if (!this.audio) return;

    this.audio.preservesPitch = preserve;
    const audio = this.audio as HTMLAudioElement & {
      mozPreservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    audio.mozPreservesPitch = preserve;
    audio.webkitPreservesPitch = preserve;
  }

  // ========================================
  // 8D Audio
  // ========================================

  /**
   * 8D Audio（自動パンニング）の有効/無効を切り替え
   */
  public set8DAudioMode(enabled: boolean, rotationPeriod = 4): void {
    if (!this.context) return;

    if (enabled) {
      this.lfoStopTimer = this.clearTimer(this.lfoStopTimer);
      this.ensure8DNodes(rotationPeriod);
      this.is8DAudioActive = true;
      this.is8DConnected = true;
      this.rebuildAudioGraph();
      if (this.lfoOscillator && this.lfoGain) {
        this.lfoOscillator.frequency.value = 1 / rotationPeriod;
        this.rampParam(this.lfoGain.gain, 1, 0.3, "linear");
      }
      return;
    }

    this.is8DAudioActive = false;
    if (!this.is8DConnected && !this.lfoOscillator) return;

    if (this.lfoGain) {
      this.rampParam(this.lfoGain.gain, 0, 0.3, "linear");
    }

    this.lfoStopTimer = this.clearTimer(this.lfoStopTimer);
    this.lfoStopTimer = setTimeout(() => {
      this.lfoStopTimer = null;
      if (!this.is8DAudioActive) {
        this.stopLfoOscillator();
        if (this.lfoGain) {
          this.resetParam(this.lfoGain.gain, 0);
        }
        if (this.stereoPanner) {
          this.stereoPanner.pan.value = 0;
        }
        this.is8DConnected = false;
        this.rebuildAudioGraph();
      }
    }, AudioEngine.BYPASS_DELAY_MS);
  }

  /**
   * 8D Audioの回転速度を変更（有効時のみ効果あり）
   */
  public set8DRotationSpeed(rotationPeriod: number): void {
    if (!this.lfoOscillator || !this.is8DAudioActive) return;

    const frequency = 1 / rotationPeriod;
    this.rampParam(this.lfoOscillator.frequency, frequency, 0.1, "linear");
  }

  // ========================================
  // Retro Mode (Old: Lo-Fi/Vintage)
  // ========================================

  /**
   * Retro モードの有効/無効を切り替え
   */
  public setRetroMode(enabled: boolean): void {
    if (!this.context) return;

    if (enabled) {
      this.retroBypassTimer = this.clearTimer(this.retroBypassTimer);
      this.ensureRetroNodes();
      this.isRetroActive = true;
      this.isRetroConnected = true;
      this.rebuildAudioGraph();

      if (this.retroHighPass && this.retroLowPass && this.distortionNode) {
        this.rampParam(this.retroHighPass.frequency, 400, 0.3, "exponential");
        this.retroHighPass.Q.value = 1.0;

        this.rampParam(this.retroLowPass.frequency, 2500, 0.3, "exponential");
        this.retroLowPass.Q.value = 1.0;

        this.distortionNode.curve = this.makeDistortionCurve(10);
      }
      return;
    }

    this.isRetroActive = false;
    if (!this.isRetroConnected) return;

    if (this.retroHighPass && this.retroLowPass && this.distortionNode) {
      this.rampParam(this.retroHighPass.frequency, 10, 0.3, "exponential");
      this.retroHighPass.Q.value = 0.5;

      this.rampParam(this.retroLowPass.frequency, 22050, 0.3, "exponential");
      this.retroLowPass.Q.value = 0.5;

      this.distortionNode.curve = null;
    }

    this.retroBypassTimer = this.clearTimer(this.retroBypassTimer);
    this.retroBypassTimer = setTimeout(() => {
      this.retroBypassTimer = null;
      if (!this.isRetroActive) {
        if (this.retroHighPass) {
          this.resetParam(this.retroHighPass.frequency, 10);
          this.retroHighPass.Q.value = 0.5;
        }
        if (this.retroLowPass) {
          this.resetParam(this.retroLowPass.frequency, 22050);
          this.retroLowPass.Q.value = 0.5;
        }
        if (this.distortionNode) {
          this.distortionNode.curve = null;
        }
        this.isRetroConnected = false;
        this.rebuildAudioGraph();
      }
    }, AudioEngine.BYPASS_DELAY_MS);
  }

  // ========================================
  // Bass Boost
  // ========================================

  /**
   * Bass Boost の有効/無効を切り替え
   */
  public setBassBoostMode(enabled: boolean): void {
    if (!this.context) return;

    if (enabled) {
      this.bassBoostBypassTimer = this.clearTimer(this.bassBoostBypassTimer);
      this.ensureBassBoostNode();
      this.isBassBoostActive = true;
      this.isBassBoostConnected = true;
      this.rebuildAudioGraph();
      if (this.bassBoostFilter) {
        this.rampParam(this.bassBoostFilter.gain, 9, 0.2, "linear");
      }
      return;
    }

    this.isBassBoostActive = false;
    if (!this.isBassBoostConnected) return;

    if (this.bassBoostFilter) {
      this.rampParam(this.bassBoostFilter.gain, 0, 0.2, "linear");
    }

    this.bassBoostBypassTimer = this.clearTimer(this.bassBoostBypassTimer);
    this.bassBoostBypassTimer = setTimeout(() => {
      this.bassBoostBypassTimer = null;
      if (!this.isBassBoostActive) {
        if (this.bassBoostFilter) {
          this.resetParam(this.bassBoostFilter.gain, 0);
        }
        this.isBassBoostConnected = false;
        this.rebuildAudioGraph();
      }
    }, AudioEngine.BYPASS_DELAY_MS);
  }

  /**
   * AudioContext とオーディオノードを破棄する
   */
  public dispose(): void {
    this.clearAllTimers();
    this.stopLfoOscillator();

    this.lfoGain?.disconnect();
    this.sourceNode?.disconnect();
    this.filters.forEach((f) => f.disconnect());
    this.spatialFilter?.disconnect();
    this.stereoPanner?.disconnect();
    this.retroHighPass?.disconnect();
    this.retroLowPass?.disconnect();
    this.distortionNode?.disconnect();
    this.bassBoostFilter?.disconnect();
    this.reverbGainNode?.disconnect();
    this.convolver?.disconnect();
    this.gainNode?.disconnect();
    this.analyser?.disconnect();

    if (this.context) {
      this.context.close().catch(() => {});
    }

    this.context = null;
    this.sourceNode = null;
    this.filters = [];
    this.gainNode = null;
    this.reverbGainNode = null;
    this.convolver = null;
    this.spatialFilter = null;
    this.stereoPanner = null;
    this.lfoGain = null;
    this.retroLowPass = null;
    this.retroHighPass = null;
    this.distortionNode = null;
    this.bassBoostFilter = null;
    this.analyser = null;

    this.isEqualizerActive = false;
    this.isSpatialActive = false;
    this.isSpatialConnected = false;
    this.isSlowedReverbActive = false;
    this.is8DAudioActive = false;
    this.is8DConnected = false;
    this.isRetroActive = false;
    this.isRetroConnected = false;
    this.isBassBoostActive = false;
    this.isBassBoostConnected = false;
    this.isReverbConnected = false;
    this.isReverbInternalConnected = false;
    this.connectedChainNodes = [];
    this.connectedReverbSource = null;
    this.isGraphBuilt = false;
    this.distortionCurveCache = null;

    this.isInitialized = false;
    this.webAudioAttached = false;
    this.initListeners.clear();
  }
}

export { AudioEngine };
