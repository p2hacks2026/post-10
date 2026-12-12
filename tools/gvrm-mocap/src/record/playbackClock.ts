// 範囲の再生の時間管理。一時停止・再開・シークを、画面や three.js に頼らず「今の時刻」だけで計算する。
// 今の時刻は now で差し替えられるので、テストでは手で進められる。
export class PlaybackClock {
  private t0 = 0;
  private len = 0;
  private loop = true;
  /** 一時停止中は、止めた位置(秒)。再生中は null */
  private pausedAt: number | null = null;

  constructor(private now: () => number = () => performance.now() / 1000) {}

  start(duration: number, loop = true) {
    this.len = duration;
    this.loop = loop;
    this.t0 = this.now();
    this.pausedAt = null;
  }

  get paused() {
    return this.pausedAt !== null;
  }

  /** 現在位置(秒)。ループ再生では長さを超えたら 0 に戻る */
  get time() {
    if (this.len <= 0) return 0;
    const t = Math.max(0, this.pausedAt ?? this.now() - this.t0);
    return this.loop ? t % this.len : Math.min(t, this.len);
  }

  pause() {
    if (this.pausedAt === null) this.pausedAt = this.time;
  }

  /** 止めた位置から続ける。t0 を「今 − 止めた位置」に置き直すので、止めている間の時間は数えない */
  resume() {
    if (this.pausedAt === null) return;
    this.t0 = this.now() - this.pausedAt;
    this.pausedAt = null;
  }

  toggle() {
    if (this.paused) this.resume();
    else this.pause();
  }

  /** 位置を動かす(0〜長さに収める)。一時停止中なら止めたまま、再生中ならそこから続ける */
  seek(seconds: number) {
    const t = Math.min(Math.max(0, seconds), this.len);
    if (this.pausedAt !== null) this.pausedAt = t;
    else this.t0 = this.now() - t;
  }
}
