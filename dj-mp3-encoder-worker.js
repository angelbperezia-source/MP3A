'use strict';

importScripts('./lame.min.js');

let encoder = null;
let pendingLeft = new Int16Array(0);
let pendingRight = new Int16Array(0);
let mp3Chunks = [];

function toPcm(samples) {
    const pcm = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
        const sample = Math.max(-1, Math.min(1, samples[i]));
        pcm[i] = sample < 0 ? sample * 32768 : sample * 32767;
    }
    return pcm;
}

function appendEncoded(bytes) {
    if (bytes.length) mp3Chunks.push(new Uint8Array(bytes));
}

function encodeSamples(leftSamples, rightSamples) {
    const left = toPcm(leftSamples);
    const right = toPcm(rightSamples);
    const size = pendingLeft.length + left.length;
    const mergedLeft = new Int16Array(size);
    const mergedRight = new Int16Array(size);
    mergedLeft.set(pendingLeft);
    mergedLeft.set(left, pendingLeft.length);
    mergedRight.set(pendingRight);
    mergedRight.set(right, pendingRight.length);

    let offset = 0;
    while (offset + 1152 <= size) {
        appendEncoded(encoder.encodeBuffer(
            mergedLeft.subarray(offset, offset + 1152),
            mergedRight.subarray(offset, offset + 1152)
        ));
        offset += 1152;
    }
    pendingLeft = mergedLeft.slice(offset);
    pendingRight = mergedRight.slice(offset);
}

self.onmessage = event => {
    try {
        const message = event.data;
        if (message.type === 'start') {
            encoder = new lamejs.Mp3Encoder(2, message.sampleRate, message.bitrate);
            self.postMessage({ type: 'ready' });
        } else if (message.type === 'samples' && encoder) {
            encodeSamples(message.left, message.right);
        } else if (message.type === 'finish' && encoder) {
            if (pendingLeft.length) appendEncoded(encoder.encodeBuffer(pendingLeft, pendingRight));
            appendEncoded(encoder.flush());
            const size = mp3Chunks.reduce((total, chunk) => total + chunk.length, 0);
            const output = new Uint8Array(size);
            let offset = 0;
            for (const chunk of mp3Chunks) {
                output.set(chunk, offset);
                offset += chunk.length;
            }
            self.postMessage({ type: 'done', buffer: output.buffer }, [output.buffer]);
            encoder = null;
            mp3Chunks = [];
        }
    } catch (error) {
        self.postMessage({ type: 'error', error: error && error.message ? error.message : String(error) });
    }
};
