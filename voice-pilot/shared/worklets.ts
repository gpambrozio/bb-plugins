// The window's two sound processors, as the text the server hands out at WORKLETS_ROUTE: an AudioWorklet module
// is loaded by address, and bb's build gives a plugin's app no address of its own for one. Both work at the
// sound context's own rate and carry 24 kHz on the wire, so a browser that will not run a 24 kHz context works too.
// Proved on the owner's Mac and phone in the device test of 2026-12-31; hold and resume came after it.
export const WORKLETS = String.raw`
const WIRE = 24000;

// The microphone, brought to 24 kHz and cut into frames of 20 ms (480 samples).
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / WIRE;
    this.pos = -1;
    this.prev = 0;
    this.frame = new Float32Array(480);
    this.filled = 0;
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel || channel.length === 0) return true;
    let p = this.pos;
    while (p < channel.length - 1) {
      const i = Math.floor(p);
      const a = i < 0 ? this.prev : channel[i];
      this.frame[this.filled] = a + (channel[i + 1] - a) * (p - i);
      this.filled += 1;
      if (this.filled === 480) {
        this.port.postMessage(this.frame, [this.frame.buffer]);
        this.frame = new Float32Array(480);
        this.filled = 0;
      }
      p += this.ratio;
    }
    this.pos = p - channel.length;
    this.prev = channel[channel.length - 1];
    return true;
  }
}
registerProcessor("vp-capture", Capture);

// One reply's sound at a time: kept until a little is there, played, counted in 24 kHz samples, silent at once
// on a hold and going on from the same sample on a resume, dropped on a cut. It posts { reply, played, state }
// with the states of shared/sound.ts.
class Player extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.jitter = options.processorOptions.jitterSamples;
    this.every = options.processorOptions.reportEveryQuanta;
    this.step = WIRE / sampleRate;
    this.reply = 0;
    this.held = 0;
    this.dropped = 0;
    this.reset();
    this.port.onmessage = (event) => this.told(event.data);
  }
  reset() {
    this.queue = [];
    this.offset = 0;
    this.queued = 0;
    this.live = false;
    this.playing = false;
    this.ended = false;
    this.played = 0;
    this.quanta = 0;
    this.s0 = 0;
    this.s1 = 0;
    this.frac = 1;
  }
  say(state, reply = this.reply, played = this.played) {
    this.port.postMessage({ reply, played, state });
  }
  told(message) {
    const { type, reply } = message;
    if (type === "audio") {
      // Sound of a reply that was cut can still be on its way.
      if (reply <= this.dropped) return;
      if (reply !== this.reply) {
        this.reset();
        this.reply = reply;
        this.live = true;
      }
      this.queue.push(message.samples);
      this.queued += message.samples.length;
    } else if (type === "end") {
      if (reply === this.reply) this.ended = true;
    } else if (type === "hold") {
      this.held = reply;
      if (reply === this.reply && this.live) this.say("held");
    } else if (type === "resume") {
      if (this.held === reply) this.held = 0;
    } else if (type === "cut") {
      this.dropped = Math.max(this.dropped, reply);
      if (this.held === reply) this.held = 0;
      const mine = reply === this.reply;
      if (mine) {
        this.queue = [];
        this.queued = 0;
        this.live = false;
      }
      this.say("cut", reply, mine ? this.played : 0);
    }
  }
  pull() {
    if (this.queue.length === 0) return null;
    const chunk = this.queue[0];
    const value = chunk[this.offset];
    this.offset += 1;
    if (this.offset >= chunk.length) {
      this.queue.shift();
      this.offset = 0;
    }
    this.queued -= 1;
    this.played += 1;
    return value;
  }
  over() {
    this.live = false;
    this.say("ended");
    return true;
  }
  process(inputs, outputs) {
    const out = outputs[0][0];
    if (!this.live || this.reply === this.held) return true;
    if (!this.playing) {
      if (this.queued >= this.jitter || (this.ended && this.queued > 0)) this.playing = true;
      else return this.ended ? this.over() : true;
    }
    for (let k = 0; k < out.length; k += 1) {
      let dry = false;
      while (this.frac >= 1 && !dry) {
        const next = this.pull();
        if (next === null) dry = true;
        else {
          this.s0 = this.s1;
          this.s1 = next;
          this.frac -= 1;
        }
      }
      if (dry) {
        // Ran dry: at the reply's end it is over; in its middle it waits until a little is there again.
        if (this.ended) return this.over();
        this.playing = false;
        break;
      }
      out[k] = this.s0 + (this.s1 - this.s0) * this.frac;
      this.frac += this.step;
    }
    this.quanta += 1;
    if (this.quanta === 1 || this.quanta % this.every === 0) this.say("playing");
    return true;
  }
}
registerProcessor("vp-player", Player);
`;
