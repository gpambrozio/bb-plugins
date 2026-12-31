// Rules over the user's written words. Each is a fixed rule on the transcript, never the model's judgement.

/** Sounds a transcriber writes for a breath, a cough or a noise rather than words. */
const FILLER = /^(?:[uäö]+h*m+|[uaoäöe]+h+|e+h+m+|e+u+h+|h+m+|m+|m+-?h+m+|e+r+|h+u+h+|shh+|tsk)$/iu;

/**
 * Whether a transcript is only noise: nothing, punctuation, or filler sounds ("um", "hmm"), so the turn it
 * ended is not answered. Any real word counts as speech.
 */
export function isNoise(text: string): boolean {
  const words = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}'-]+/u)
    .map((word) => word.replace(/^['-]+|['-]+$/gu, ""))
    .filter((word) => word !== "");
  return words.every((word) => FILLER.test(word));
}
