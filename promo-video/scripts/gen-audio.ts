// Deterministic 66.0s, 48kHz stereo 16-bit PCM WAV soundtrack synthesizer for pi-skills-defer promo video.
// Zero external dependencies; run with `bun promo-video/scripts/gen-audio.ts`.

const SAMPLE_RATE = 48000;
const DURATION_SEC = 66.0;
const TOTAL_SAMPLES = Math.floor(SAMPLE_RATE * DURATION_SEC);
const BPM = 110;
const BEAT_SEC = 60 / BPM; // ~0.54545s
const BAR_SEC = BEAT_SEC * 4; // ~2.1818s

const left = new Float32Array(TOTAL_SAMPLES);
const right = new Float32Array(TOTAL_SAMPLES);

// Deterministic PRNG (Mulberry32) for noise sweeps — never Math.random()
function createRng(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s += 0x6d2b79f5;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function midiToHz(midi: number): number {
	return 440 * Math.pow(2, (midi - 69) / 12);
}

function clamp(v: number, lo: number, hi: number): number {
	return v < lo ? lo : v > hi ? hi : v;
}

function addStereo(idx: number, sigL: number, sigR: number): void {
	if (idx < 0 || idx >= TOTAL_SAMPLES) return;
	left[idx] += sigL;
	right[idx] += sigR;
}

// 1. Chord progression: Dm9 -> Bbmaj7 -> Fmaj7 -> C6/9
interface ChordDef {
	bass: number;
	notes: number[];
	arp: number[];
}

const CHORDS: ChordDef[] = [
	{ bass: 38, notes: [50, 53, 57, 60, 64], arp: [62, 65, 69, 72, 76, 72, 69, 65] }, // Dm9
	{ bass: 46, notes: [46, 53, 57, 62, 65], arp: [62, 65, 69, 74, 77, 74, 69, 65] }, // Bbmaj7
	{ bass: 41, notes: [48, 53, 57, 60, 64], arp: [60, 64, 69, 72, 76, 72, 69, 64] }, // Fmaj7
	{ bass: 48, notes: [48, 52, 55, 57, 62], arp: [60, 62, 67, 72, 74, 72, 67, 64] }, // C6/9
];

const numBars = Math.ceil(DURATION_SEC / BAR_SEC) + 1;

// Warm detuned pad + gentle lowpass movement + sub bass pulse
for (let bar = 0; bar < numBars; bar++) {
	const chord = CHORDS[bar % CHORDS.length];
	const barStartSec = bar * BAR_SEC;
	const barEndSec = barStartSec + BAR_SEC;
	const startIdx = Math.floor(barStartSec * SAMPLE_RATE);
	const endIdx = Math.min(TOTAL_SAMPLES, Math.floor((barEndSec + 0.6) * SAMPLE_RATE));

	const padFreqs = chord.notes.map(midiToHz);
	const bassHz = midiToHz(chord.bass);

	// Energy arc across the 66s film: gentle intro, energetic middle, warm clean outro
	const barMidSec = (barStartSec + barEndSec) * 0.5;
	let sectionGain = 1.0;
	if (barMidSec < 7.2) sectionGain = 0.72;
	else if (barMidSec >= 32 && barMidSec < 56) sectionGain = 1.08;
	else if (barMidSec >= 61.5) sectionGain = 0.78;

	for (let i = startIdx; i < endIdx; i++) {
		const t = i / SAMPLE_RATE;
		const local = t - barStartSec;
		const env =
			clamp(local / 0.35, 0, 1) *
			(local < BAR_SEC ? 1.0 : Math.max(0, 1 - (local - BAR_SEC) / 0.6));

		let padL = 0;
		let padR = 0;
		for (let n = 0; n < padFreqs.length; n++) {
			const f = padFreqs[n];
			const pan = (n / (padFreqs.length - 1)) * 0.6 - 0.3;
			const detune = 0.0028;
			const s1 = Math.sin(2 * Math.PI * f * (1 - detune) * t);
			const s2 = Math.sin(2 * Math.PI * f * (1 + detune) * t + 0.4 * n);
			const warm = 0.16 * Math.sin(2 * Math.PI * (f * 2) * t + n);
			const voice = (s1 + s2 + warm) * 0.032;
			padL += voice * (1 - pan);
			padR += voice * (1 + pan);
		}

		// Subtle breathing low-mid pulse synchronized to beat
		const beatPhase = (local % BEAT_SEC) / BEAT_SEC;
		const subEnv = Math.exp(-beatPhase * 4.2) * (local < BAR_SEC ? 1 : 0);
		const sub = Math.sin(2 * Math.PI * bassHz * t) * subEnv * 0.145 * sectionGain;
		const subClick = Math.sin(2 * Math.PI * (bassHz * 2) * t) * Math.exp(-beatPhase * 18) * 0.025 * sectionGain;

		addStereo(i, padL * env * sectionGain + sub + subClick, padR * env * sectionGain + sub + subClick);
	}

	// Crystalline eighth-note pentatonic arpeggio (light, airy, modern tech feel)
	const stepSec = BEAT_SEC * 0.5;
	const stepsInBar = 8;
	for (let step = 0; step < stepsInBar; step++) {
		const noteStart = barStartSec + step * stepSec;
		if (noteStart >= DURATION_SEC - 2.0) continue;
		// Keep intro sparser
		if (noteStart < 3.0 && step % 2 === 1) continue;

		const midi = chord.arp[step % chord.arp.length];
		const hz = midiToHz(midi);
		const nStartIdx = Math.floor(noteStart * SAMPLE_RATE);
		const nLen = Math.floor(0.42 * SAMPLE_RATE);
		const pan = Math.sin(step * 1.15) * 0.42;
		const vel = (step % 2 === 0 ? 0.048 : 0.032) * sectionGain;

		for (let k = 0; k < nLen; k++) {
			const idx = nStartIdx + k;
			if (idx >= TOTAL_SAMPLES) break;
			const lt = k / SAMPLE_RATE;
			const env = clamp(lt / 0.008, 0, 1) * Math.exp(-lt * 8.5);
			const tone =
				Math.sin(2 * Math.PI * hz * lt) * 0.8 +
				Math.sin(2 * Math.PI * hz * 2 * lt) * 0.2 * Math.exp(-lt * 16);
			const v = tone * env * vel;
			addStereo(idx, v * (1 - pan), v * (1 + pan));
		}
	}

	// Soft hi-hat tick on off-beats after 7.2s through 61s
	if (barStartSec >= 6.8 && barStartSec < 60.5) {
		const hatRng = createRng(9001 + bar * 31);
		for (let step = 0; step < 8; step++) {
			if (step % 2 === 0) continue;
			const hStart = barStartSec + step * stepSec;
			const hIdx = Math.floor(hStart * SAMPLE_RATE);
			const hLen = Math.floor(0.045 * SAMPLE_RATE);
			let prev = 0;
			for (let k = 0; k < hLen; k++) {
				const idx = hIdx + k;
				if (idx >= TOTAL_SAMPLES) break;
				const lt = k / SAMPLE_RATE;
				const noise = hatRng() * 2 - 1;
				const hp = noise - prev * 0.92; // simple high-pass shimmer
				prev = noise;
				const env = Math.exp(-lt * 75) * 0.022;
				addStereo(idx, hp * env, hp * env);
			}
		}
	}
}

// 2. Smooth filtered noise transition swells peaking precisely at scene cuts
function addWhoosh(peakSec: number, preSec = 0.55, postSec = 0.35, gain = 0.11, seed = 42): void {
	const rng = createRng(seed);
	const startIdx = Math.max(0, Math.floor((peakSec - preSec) * SAMPLE_RATE));
	const endIdx = Math.min(TOTAL_SAMPLES, Math.floor((peakSec + postSec) * SAMPLE_RATE));
	let lpL = 0;
	let lpR = 0;

	for (let i = startIdx; i < endIdx; i++) {
		const t = i / SAMPLE_RATE;
		const dist = t - peakSec;
		const env =
			dist < 0
				? Math.pow(clamp(1 + dist / preSec, 0, 1), 2.1)
				: Math.pow(clamp(1 - dist / postSec, 0, 1), 1.8);
		const alpha = 0.03 + 0.22 * env;
		const nL = rng() * 2 - 1;
		const nR = rng() * 2 - 1;
		lpL += (nL - lpL) * alpha;
		lpR += (nR - lpR) * alpha;
		addStereo(i, lpL * env * gain, lpR * env * gain);
	}
}

// Soft crystalline ping/chime for UI reveals & key metrics
function addPing(startSec: number, midi: number, gain = 0.085, decay = 6.2, pan = 0): void {
	const startIdx = Math.floor(startSec * SAMPLE_RATE);
	const len = Math.floor(0.9 * SAMPLE_RATE);
	const hz = midiToHz(midi);
	for (let k = 0; k < len; k++) {
		const idx = startIdx + k;
		if (idx >= TOTAL_SAMPLES) break;
		const lt = k / SAMPLE_RATE;
		const env = clamp(lt / 0.006, 0, 1) * Math.exp(-lt * decay);
		const sig =
			(Math.sin(2 * Math.PI * hz * lt) * 0.72 +
				Math.sin(2 * Math.PI * hz * 1.5 * lt) * 0.16 * Math.exp(-lt * 10) +
				Math.sin(2 * Math.PI * hz * 2.0 * lt) * 0.12 * Math.exp(-lt * 14)) *
			env *
			gain;
		addStereo(idx, sig * (1 - pan), sig * (1 + pan));
	}
}

// Soft low impact thump for hero lockups & section landings
function addSoftImpact(startSec: number, gain = 0.19): void {
	const startIdx = Math.floor(startSec * SAMPLE_RATE);
	const len = Math.floor(0.45 * SAMPLE_RATE);
	let phase = 0;
	for (let k = 0; k < len; k++) {
		const idx = startIdx + k;
		if (idx >= TOTAL_SAMPLES) break;
		const lt = k / SAMPLE_RATE;
		const freq = 48 + 90 * Math.exp(-lt * 20);
		phase += (2 * Math.PI * freq) / SAMPLE_RATE;
		const env = clamp(lt / 0.005, 0, 1) * Math.exp(-lt * 8.5);
		const sig = Math.sin(phase) * env * gain;
		addStereo(idx, sig, sig);
	}
}

// Scene transition swells (exact cut timestamps)
const CUTS = [10.0, 21.0, 32.0, 45.0, 56.0];
CUTS.forEach((cut, idx) => {
	addWhoosh(cut, 0.58, 0.38, 0.12, 1000 + idx * 77);
	addSoftImpact(cut, 0.16);
});

// Synchronized UI reveal pings aligned to scene beats
// S1: hook + hero lockup collapse
addPing(0.35, 69, 0.075, 5.5, -0.15);
addPing(7.2, 74, 0.095, 4.2, 0.0);
addPing(7.32, 81, 0.075, 4.5, 0.2);
addSoftImpact(7.2, 0.21);

// S2: two-tier cards + cache hit badges
addPing(10.6, 72, 0.075, 5.5, -0.25);
addPing(11.3, 76, 0.075, 5.5, 0.25);
addPing(15.5, 79, 0.08, 5.0, -0.2);
addPing(16.2, 81, 0.08, 5.0, 0.0);
addPing(16.9, 84, 0.09, 4.5, 0.25);

// S3: signals + /skills TUI
addPing(21.6, 74, 0.07, 6.0, -0.3);
addPing(22.1, 76, 0.07, 6.0, 0.0);
addPing(22.6, 79, 0.07, 6.0, 0.3);
addPing(26.6, 81, 0.075, 5.5, 0.0);

// S4: parallel pipeline + availability update push
addPing(32.8, 69, 0.068, 6.5, -0.25);
addPing(33.7, 74, 0.068, 6.5, 0.0);
addPing(34.6, 79, 0.078, 5.5, 0.25);
addPing(38.5, 76, 0.088, 4.6, -0.1);
addPing(38.68, 84, 0.088, 4.2, 0.2);

// S5: KPI metrics staggered pings
addPing(45.7, 72, 0.078, 5.5, -0.28);
addPing(46.2, 76, 0.078, 5.5, 0.28);
addPing(46.7, 79, 0.078, 5.5, -0.28);
addPing(47.2, 84, 0.085, 5.0, 0.28);
addPing(50.6, 74, 0.07, 5.5, 0.0);

// S6: install commands + final warm chord shimmer
addPing(56.8, 72, 0.075, 6.0, -0.15);
addPing(57.8, 76, 0.075, 6.0, 0.0);
addPing(58.8, 79, 0.085, 5.5, 0.15);
addPing(61.5, 62, 0.075, 2.2, -0.25);
addPing(61.56, 69, 0.075, 2.1, 0.0);
addPing(61.62, 74, 0.075, 2.0, 0.25);
addPing(61.7, 76, 0.065, 1.9, 0.35);

// 3. Master gentle lowpass warmth, soft tanh glue, fade-in/out
const fadeInSamples = Math.floor(0.8 * SAMPLE_RATE);
const fadeOutSamples = Math.floor(2.0 * SAMPLE_RATE);
let outL = 0;
let outR = 0;

for (let i = 0; i < TOTAL_SAMPLES; i++) {
	// Gentle one-pole smoothing to prevent harsh aliasing
	outL += (left[i] - outL) * 0.62;
	outR += (right[i] - outR) * 0.62;

	let env = 1.0;
	if (i < fadeInSamples) {
		env = i / fadeInSamples;
	} else if (i > TOTAL_SAMPLES - fadeOutSamples) {
		env = (TOTAL_SAMPLES - i) / fadeOutSamples;
	}

	left[i] = Math.tanh(outL * 1.15) * env * 0.85;
	right[i] = Math.tanh(outR * 1.15) * env * 0.85;
}

// Encode 16-bit PCM stereo WAV
const numChannels = 2;
const bytesPerSample = 2;
const dataSize = TOTAL_SAMPLES * numChannels * bytesPerSample;
const buffer = new ArrayBuffer(44 + dataSize);
const view = new DataView(buffer);

function writeStr(offset: number, s: string): void {
	for (let i = 0; i < s.length; i++) {
		view.setUint8(offset + i, s.charCodeAt(i));
	}
}

writeStr(0, "RIFF");
view.setUint32(4, 36 + dataSize, true);
writeStr(8, "WAVE");
writeStr(12, "fmt ");
view.setUint32(16, 16, true);
view.setUint16(20, 1, true); // PCM
view.setUint16(22, numChannels, true);
view.setUint32(24, SAMPLE_RATE, true);
view.setUint32(28, SAMPLE_RATE * numChannels * bytesPerSample, true);
view.setUint16(32, numChannels * bytesPerSample, true);
view.setUint16(34, 16, true);
writeStr(36, "data");
view.setUint32(40, dataSize, true);

let offset = 44;
for (let i = 0; i < TOTAL_SAMPLES; i++) {
	const sL = Math.round(clamp(left[i], -1, 1) * 32767);
	const sR = Math.round(clamp(right[i], -1, 1) * 32767);
	view.setInt16(offset, sL, true);
	view.setInt16(offset + 2, sR, true);
	offset += 4;
}

const outPath = new URL("../assets/soundtrack-raw.wav", import.meta.url);
await Bun.write(outPath, buffer);
console.log(`Generated ${TOTAL_SAMPLES} samples (${DURATION_SEC}s @ ${SAMPLE_RATE}Hz) -> promo-video/assets/soundtrack-raw.wav`);
