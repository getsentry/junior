const DEFAULT_K1 = 1.2;

export function bm25InverseDocumentFrequency(
  documentCount: number,
  documentFrequency: number,
): number {
  return Math.log(
    1 + (documentCount - documentFrequency + 0.5) / (documentFrequency + 0.5),
  );
}

export function bm25NormalizedFrequency(
  termFrequency: number,
  length: number,
  meanLength: number,
  b: number,
): number {
  const lengthRatio = meanLength === 0 ? 1 : length / meanLength;
  return termFrequency / (1 - b + b * lengthRatio);
}

export function bm25Saturation(frequency: number, k1 = DEFAULT_K1): number {
  return (frequency * (k1 + 1)) / (frequency + k1);
}
