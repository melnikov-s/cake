/** What an open microphone delivered, as numbers for the log. It keeps no audio and no words. */
export class ListeningTotals {
  private loudest = 0;
  private speechSamples = 0;

  delivered(samples: Float32Array): void {
    for (const sample of samples)
      if (Number.isFinite(sample)) this.loudest = Math.max(this.loudest, Math.abs(sample));
  }
  classified(samples: { readonly length: number }, speech: boolean): void {
    if (speech) this.speechSamples += samples.length;
  }
  /** `peak` 0 is a silent microphone. A peak without speech is sound that was not taken for speech. */
  report() {
    return {
      speechMs: Math.round(this.speechSamples / 16),
      peak: Math.round(Math.min(1, this.loudest) * 1000) / 1000,
    };
  }
}
