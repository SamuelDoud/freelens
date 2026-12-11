/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

// Sends the report form as the app does: the body as JSON, with a proof-of-work over it.
(() => {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
    0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
    0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
    0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
    0xc67178f2,
  ]);
  const W = new Uint32Array(64);

  /** The first word of SHA-256 over an ASCII string: enough to count its leading zero bits up to 32. */
  const sha256FirstWord = (text) => {
    const length = text.length;
    const blocks = ((length + 8) >> 6) + 1;
    const words = new Uint32Array(blocks * 16);

    for (let i = 0; i < length; i++) {
      words[i >> 2] |= text.charCodeAt(i) << (24 - (i % 4) * 8);
    }
    words[length >> 2] |= 0x80 << (24 - (length % 4) * 8);
    words[blocks * 16 - 1] = length * 8;

    let h0 = 0x6a09e667;
    let h1 = 0xbb67ae85;
    let h2 = 0x3c6ef372;
    let h3 = 0xa54ff53a;
    let h4 = 0x510e527f;
    let h5 = 0x9b05688c;
    let h6 = 0x1f83d9ab;
    let h7 = 0x5be0cd19;

    for (let block = 0; block < blocks; block++) {
      for (let t = 0; t < 64; t++) {
        if (t < 16) {
          W[t] = words[block * 16 + t];
        } else {
          const a = W[t - 15];
          const b = W[t - 2];
          const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
          const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
          W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
        }
      }
      let a = h0;
      let b = h1;
      let c = h2;
      let d = h3;
      let e = h4;
      let f = h5;
      let g = h6;
      let h = h7;

      for (let t = 0; t < 64; t++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[t] + W[t]) | 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) | 0;

        h = g;
        g = f;
        f = e;
        e = (d + t1) | 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) | 0;
      }
      h0 = (h0 + a) | 0;
      h1 = (h1 + b) | 0;
      h2 = (h2 + c) | 0;
      h3 = (h3 + d) | 0;
      h4 = (h4 + e) | 0;
      h5 = (h5 + f) | 0;
      h6 = (h6 + g) | 0;
      h7 = (h7 + h) | 0;
    }

    return h0 >>> 0;
  };

  const hex = (buffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

  const solve = async (challenge, difficulty, bodyHash) => {
    const prefix = `${challenge}:`;
    const suffix = `:${bodyHash}`;

    for (let nonce = 0; ; nonce++) {
      if (Math.clz32(sha256FirstWord(prefix + nonce + suffix)) >= difficulty) {
        return String(nonce);
      }
      if (nonce % 20000 === 19999) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
  };

  const form = document.getElementById("report");
  const status = document.getElementById("status");
  const send = document.getElementById("send");
  const base = form.dataset.base;

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    send.disabled = true;
    status.className = "";
    status.textContent = "Sending…";

    const value = (id) => document.getElementById(id).value.trim();
    const report = {
      schema: 1,
      kind: "bug",
      source: "web",
      description: value("description"),
      app: { version: value("version"), os: value("os") },
    };
    const email = value("email");

    if (email) {
      report.email = email;
    }

    try {
      const body = JSON.stringify(report);
      const bodyHash = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
      const challengeResponse = await fetch(`${base}/api/challenge`, { cache: "no-store" });
      const issued = await challengeResponse.json();

      if (!challengeResponse.ok) {
        throw new Error(issued.error ?? `The receiver answered ${challengeResponse.status}.`);
      }
      const nonce = await solve(issued.challenge, issued.difficulty, bodyHash);
      const response = await fetch(`${base}/api`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Freelens-Challenge": issued.challenge,
          "X-Freelens-Nonce": nonce,
        },
        body,
      });
      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error ?? `The receiver answered ${response.status}.`);
      }
      form.reset();
      status.textContent = `Sent. Reference ${result.id}. Thank you.`;
    } catch (error) {
      status.className = "error";
      status.textContent = `Not sent: ${error.message}`;
    } finally {
      send.disabled = false;
    }
  });
})();
