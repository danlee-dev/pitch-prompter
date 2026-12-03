"use client";

// A teleprompter that listens. The phone's microphone streams 16 kHz PCM to Soniox real-time; the
// recognised words are aligned against the script (Smith-Waterman on Hangul/Latin letters only, so
// "614명" vs "육백십사 명" does not matter) and the screen stays on the sentence being said.
// Tapping the arrows moves by sentence when recognition is off or wrong. On a laptop the same moves
// are on the keyboard (arrows, space, page keys, so a presentation clicker works) and on a click.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { TAIL, BACK, keep, norm, fmt, buildModel, locate } from "@/lib/align";

const WS_URL = "wss://stt-rt.soniox.com/transcribe-websocket";

function parts(text) {
  // "**614명**" -> bold runs
  const out = [];
  text.split(/(\*\*[^*]+\*\*)/).forEach((p) => {
    if (!p) return;
    if (p.startsWith("**")) out.push({ t: p.slice(2, -2), b: true });
    else out.push({ t: p, b: false });
  });
  return out;
}

function Rich({ text }) {
  return parts(text).map((p, i) => (p.b ? <b key={i}>{p.t}</b> : <span key={i}>{p.t}</span>));
}

// Numbers in an answer stand out from across the table.
function Nums({ text }) {
  const re = /(\d[\d,.]*\s?(?:%|퍼센트|명|만 원|억 원|원|곳|배|시간|분|건|개|주|년|기)?)/g;
  return text.split(re).map((p, i) => (i % 2 ? <b key={i}>{p}</b> : <span key={i}>{p}</span>));
}

// The current sentence, letters already said in grey.
function Spoken({ text, said }) {
  const runs = [];
  let count = 0;
  for (const p of parts(text)) {
    for (const ch of p.t) {
      if (keep(ch.toLowerCase())) count++;
      const s = count > 0 && count <= said;
      const last = runs[runs.length - 1];
      if (last && last.s === s && last.b === p.b) last.t += ch;
      else runs.push({ t: ch, s, b: p.b });
    }
  }
  return runs.map((r, i) => (
    <span key={i} className={r.s ? "s" : "u"}>{r.b ? <b>{r.t}</b> : r.t}</span>
  ));
}

const WORKLET = `
class Pcm extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 16000; this.acc = 0; this.sum = 0; this.n = 0; this.out = []; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i]; this.n++; this.acc += 1;
      if (this.acc >= this.ratio) { this.acc -= this.ratio; this.out.push(this.sum / this.n); this.sum = 0; this.n = 0; }
    }
    if (this.out.length >= 1600) {
      const pcm = new Int16Array(this.out.length);
      for (let i = 0; i < this.out.length; i++) { const v = Math.max(-1, Math.min(1, this.out[i])); pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff; }
      this.port.postMessage(pcm.buffer, [pcm.buffer]);
      this.out = [];
    }
    return true;
  }
}
registerProcessor('pcm', Pcm);
`;

export default function Page() {
  const [pass, setPass] = useState("");
  const [model, setModel] = useState(null);
  const [gateErr, setGateErr] = useState("");
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState("idle"); // idle | connecting | listening | manual | error
  const [pos, setPos] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [qa, setQa] = useState(false); // Q&A screen: questions are answered by Claude
  const [answer, setAnswer] = useState(null); // { q, ref, a, done }
  const [lastHeard, setLastHeard] = useState("");

  const posRef = useRef(0);
  const heard = useRef({ final: "", live: "" });
  const wsRef = useRef(null);
  const audio = useRef(null);
  const runRef = useRef(false);
  const startedAt = useRef(0);
  const wake = useRef(null);
  const qaRef = useRef(false);
  const utter = useRef({ text: "", prev: "", timer: null });
  const askSeq = useRef(0);
  const shownSeq = useRef(0);

  // passcode from #k=..., remembered on this phone
  useEffect(() => {
    let k = "";
    try {
      const m = location.hash.match(/k=([^&]+)/);
      if (m) {
        k = decodeURIComponent(m[1]);
        localStorage.setItem("pp_pass", k);
        history.replaceState(null, "", location.pathname);
      } else k = localStorage.getItem("pp_pass") || "";
    } catch {}
    if (k) setPass(k);
  }, []);

  const loadScript = useCallback(async (k) => {
    setGateErr("");
    const res = await fetch("/api/script", { headers: { "x-pass": k }, cache: "no-store" });
    if (!res.ok) { setGateErr("코드가 맞지 않습니다."); return; }
    try { localStorage.setItem("pp_pass", k); } catch {}
    setModel(buildModel(await res.json()));
  }, []);

  useEffect(() => { if (pass && !model) loadScript(pass); }, [pass, model, loadScript]);

  const moveTo = useCallback((p) => {
    posRef.current = p;
    setPos(p);
  }, []);

  const onSpeech = useCallback(() => {
    if (!model) return;
    const tail = norm(heard.current.final + heard.current.live).slice(-TAIL);
    if (tail.length < 6) return;
    const p = locate(model, tail, posRef.current);
    if (p >= 0 && p >= posRef.current - BACK) moveTo(p);
  }, [model, moveTo]);

  // One request per finished utterance in Q&A. Claude answers "SKIP" unless it hears a judge's question;
  // the newest question that starts answering takes the screen, older ones keep streaming only if shown.
  const ask = useCallback(async (utterance, previous) => {
    const id = ++askSeq.current;
    let res;
    try {
      res = await fetch("/api/answer", {
        method: "POST",
        headers: { "x-pass": pass, "Content-Type": "application/json" },
        body: JSON.stringify({ utterance, previous }),
      });
    } catch { return; }
    if (!res.ok || !res.body) return;
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buf += dec.decode(value, { stream: true });
      const head = buf.trimStart();
      if (head.startsWith("SKIP") || head.startsWith("ERR")) { reader.cancel(); return; }
      if (head.includes("\n") && head.startsWith("Q:")) {
        if (id > shownSeq.current) shownSeq.current = id;
        if (id === shownSeq.current) {
          const q = (head.match(/^Q:\s*(.*)$/m) || [])[1] || "";
          const ref = (head.match(/^부록:\s*(.*)$/m) || [])[1] || "";
          const a = (head.match(/^A:\s*([\s\S]*)$/m) || [])[1] || "";
          setAnswer({ q: q.trim(), ref: ref.trim(), a: a.replace(/\nERR\s*$/, "").trim(), done });
        }
      }
      if (done) return;
    }
  }, [pass]);

  // dev only: drive the Q&A path without a microphone (window.__ppAsk("질문"))
  useEffect(() => { if (process.env.NODE_ENV !== "production") window.__ppAsk = ask; }, [ask]);

  const endUtterance = useCallback(() => {
    const u = utter.current;
    clearTimeout(u.timer);
    const text = u.text.trim();
    u.text = "";
    if (text.replace(/\s/g, "").length < 6) return;
    if (qaRef.current) ask(text, u.prev);
    u.prev = text;
  }, [ask]);

  const connect = useCallback(async () => {
    if (!runRef.current) return;
    setStatus("connecting");
    let apiKey;
    try {
      const r = await fetch("/api/key", { method: "POST", headers: { "x-pass": pass } });
      if (!r.ok) throw new Error(String(r.status));
      apiKey = (await r.json()).apiKey;
    } catch {
      setStatus("error");
      if (runRef.current) setTimeout(connect, 3000);
      return;
    }
    const ws = new WebSocket(WS_URL);
    ws.binaryType = "arraybuffer";
    wsRef.current = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({
        api_key: apiKey,
        model: "stt-rt-v5",
        audio_format: "pcm_s16le",
        sample_rate: 16000,
        num_channels: 1,
        language_hints: ["ko"],
        enable_endpoint_detection: true,
        context: { terms: ["노트모", "녹강", "LMS", "에브리타임", "크레딧팩", "마인드맵", "파일럿", "ChatGPT", "VC", "SNS", "AI 커넥터"] },
      }));
      setStatus("listening");
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== "string") return;
      const msg = JSON.parse(e.data);
      if (msg.error_code) { setStatus("error"); return; }
      if (!msg.tokens) return;
      let live = "", gotFinal = false;
      for (const t of msg.tokens) {
        if (t.text === "<end>") { endUtterance(); continue; }
        if (t.text === "<fin>") continue;
        if (t.is_final) { heard.current.final += t.text; utter.current.text += t.text; gotFinal = true; }
        else live += t.text;
      }
      heard.current.final = heard.current.final.slice(-300);
      heard.current.live = live;
      if (gotFinal) {
        // a pause the endpoint detector missed still ends the utterance
        clearTimeout(utter.current.timer);
        utter.current.timer = setTimeout(endUtterance, 2200);
      }
      setLastHeard((heard.current.final + live).slice(-60));
      onSpeech();
    };
    ws.onclose = () => {
      if (wsRef.current === ws) wsRef.current = null;
      if (runRef.current) { setStatus("connecting"); setTimeout(connect, 800); }
    };
    ws.onerror = () => {};
  }, [pass, onSpeech, endUtterance]);

  const start = useCallback(async (withMic = true) => {
    if (runRef.current) return;
    runRef.current = true;
    setRunning(true);
    startedAt.current = performance.now();
    try { wake.current = await navigator.wakeLock?.request("screen"); } catch {}
    if (!withMic) { setStatus("manual"); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
      await ctx.audioWorklet.addModule(url);
      const src = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, "pcm");
      node.port.onmessage = (e) => {
        const ws = wsRef.current;
        if (ws && ws.readyState === 1) ws.send(e.data);
      };
      src.connect(node);
      audio.current = { stream, ctx, node };
      connect();
    } catch {
      setStatus("manual"); // no microphone: arrows only
    }
  }, [connect]);

  const stop = useCallback(() => {
    runRef.current = false;
    setRunning(false);
    setStatus("idle");
    try { wsRef.current?.send(""); wsRef.current?.close(); } catch {}
    wsRef.current = null;
    const a = audio.current;
    if (a) { a.stream.getTracks().forEach((t) => t.stop()); a.ctx.close(); audio.current = null; }
    try { wake.current?.release(); } catch {}
  }, []);

  const reset = useCallback(() => {
    heard.current = { final: "", live: "" };
    moveTo(0);
    startedAt.current = performance.now();
    setElapsed(0);
  }, [moveTo]);

  // keep the screen awake after returning to the tab
  useEffect(() => {
    const again = async () => {
      if (document.visibilityState === "visible" && runRef.current) {
        try { wake.current = await navigator.wakeLock?.request("screen"); } catch {}
      }
    };
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, []);

  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setElapsed((performance.now() - startedAt.current) / 1000), 250);
    return () => clearInterval(id);
  }, [running]);

  useEffect(() => () => stop(), [stop]);

  useEffect(() => { qaRef.current = qa; }, [qa]);
  useEffect(() => {
    if (model && running && pos >= model.chars.length - 4) setQa(true);
  }, [model, running, pos]);

  const view = useMemo(() => {
    if (!model) return null;
    const { sentences, charSent, chars, sections } = model;
    const idx = pos >= chars.length ? sentences.length - 1 : charSent[pos];
    const s = sentences[idx];
    const said = pos >= chars.length ? s.len : pos - s.start;
    return { idx, s, said, prev: sentences[idx - 1], next: sentences[idx + 1], next2: sentences[idx + 2], sections };
  }, [model, pos]);

  const jump = useCallback((d) => {
    if (!model) return;
    const { sentences } = model;
    const target = Math.max(0, Math.min(sentences.length - 1, (view?.idx ?? 0) + d));
    heard.current = { final: "", live: "" };
    moveTo(sentences[target].start);
  }, [model, view, moveTo]);

  // Shift + arrow: first sentence of the next slide, or back to the start of this one (then the one before).
  const jumpSection = useCallback((d) => {
    if (!model || !view) return;
    const { sentences } = model;
    const si = view.s.si;
    const first = (k) => sentences.findIndex((x) => x.si === k);
    let target;
    if (d > 0) target = first(si + 1);
    else target = view.idx > first(si) ? first(si) : first(Math.max(0, si - 1));
    if (target < 0) return;
    heard.current = { final: "", live: "" };
    moveTo(sentences[target].start);
  }, [model, view, moveTo]);

  // Keyboard and presentation clickers (they send PageDown/PageUp or arrows).
  useEffect(() => {
    if (!running || qa) return;
    const onKey = (e) => {
      if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) return;
      const fwd = ["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(e.key);
      const back = ["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(e.key);
      if (!fwd && !back) return;
      e.preventDefault();
      if (e.shiftKey) jumpSection(fwd ? 1 : -1);
      else jump(fwd ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [running, qa, jump, jumpSection]);

  // Click on the script: left quarter goes back a sentence, anywhere else goes forward.
  const onStageClick = useCallback((e) => {
    const r = e.currentTarget.getBoundingClientRect();
    jump(e.clientX - r.left < r.width * 0.25 ? -1 : 1);
  }, [jump]);

  // Laptop: the current sentence as large as the screen allows, shrunk only when a long one would not fit.
  const stageRef = useRef(null);
  const curRef = useRef(null);
  const [vw, setVw] = useState(0);
  useEffect(() => {
    const on = () => setVw(window.innerWidth + window.innerHeight / 10000);
    on();
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  useLayoutEffect(() => {
    const st = stageRef.current, cur = curRef.current;
    if (!st || !cur) return;
    cur.style.fontSize = "";
    if (window.innerWidth < 900) return;
    const room = st.clientHeight * 0.62;
    let size = parseFloat(getComputedStyle(cur).fontSize);
    const cs = getComputedStyle(st);
    const extra = parseFloat(cs.rowGap || "0") * (st.children.length - 1) + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const fits = () => cur.scrollHeight <= room && [...st.children].reduce((h, c) => h + c.offsetHeight, 0) + extra <= st.clientHeight;
    while (!fits() && size > 40) {
      size -= 4;
      cur.style.fontSize = `${size}px`;
    }
  }, [view?.idx, vw, running, qa]);

  if (!model) {
    return (
      <main className="gate">
        <h1>발표 프롬프터</h1>
        <p>대본 코드를 넣어 주세요.</p>
        <form onSubmit={(e) => { e.preventDefault(); const k = e.currentTarget.k.value.trim(); if (k) { setPass(k); loadScript(k); } }} style={{ display: "grid", gap: 14 }}>
          <input className="pass" name="k" type="password" autoComplete="off" defaultValue={pass} placeholder="코드" />
          <button className="go" type="submit">열기</button>
          {gateErr && <div className="err">{gateErr}</div>}
        </form>
      </main>
    );
  }

  if (!running) {
    return (
      <main className="gate">
        <h1>말하는 위치를<br />따라갑니다</h1>
        <p>시작을 누르고 마이크를 허용하세요. 말하는 문장이 크게, 다음 문장이 아래에 나옵니다. 인식이 엇나가면 아래 화살표로 한 문장씩 옮길 수 있습니다.</p>
        <p className="keys-help">노트북에서는 화면 클릭, 스페이스, → 로 다음 문장, ← 로 이전 문장입니다. Shift를 같이 누르면 장 단위로 움직입니다. 발표용 클리커도 됩니다.</p>
        <button className="go" onClick={() => start(true)}>시작</button>
        <button className="go ghost" onClick={() => start(false)}>마이크 없이 시작 · 직접 넘기기</button>
        {pos > 0 && <button className="status" onClick={reset} style={{ height: 44 }}>처음부터</button>}
      </main>
    );
  }

  const statusWord = { connecting: "연결 중", listening: "듣는 중", manual: "마이크 없음", error: "인식 연결 실패 · 다시 시도 중", idle: "" }[status];

  if (qa) {
    return (
      <main className="app">
        <header>
          <div className="bar">
            <div className="sec"><span className="sec-no">Q&amp;A</span><span className="sec-name">질의응답</span></div>
            <div className="clock"><div className="clock-now">{fmt(elapsed)}</div><div className="clock-goal">{statusWord}</div></div>
          </div>
        </header>
        <section className="stage qa">
          {answer ? (
            <>
              <div className="qa-q">{answer.q}</div>
              {answer.ref && answer.ref !== "없음" && <div className="qa-ref">{answer.ref}</div>}
              <div className="qa-a"><Nums text={answer.a} /></div>
            </>
          ) : (
            <div className="qa-wait">질문이 들리면 답이 여기에 뜹니다.</div>
          )}
        </section>
        <footer className="foot qa-foot">
          <button className="nav wide" onClick={() => setQa(false)}>대본</button>
          <div className="heard">{lastHeard}</div>
          <button className="nav wide" onClick={() => setAnswer(null)}>지우기</button>
        </footer>
      </main>
    );
  }

  const { s, said, prev, next, next2, sections } = view;
  const sec = sections[s.si];
  const late = elapsed > sec.end + 3;
  const nextIsNewSection = next && next.si !== s.si;
  // an action written in the script for this sentence (raise the phone, stop the recording, ...)
  const k = view.idx - model.sentences.findIndex((x) => x.si === s.si);
  const cue = sec.cues?.[k];
  const turnOn = !!cue || nextIsNewSection;
  const statusText = { connecting: "연결 중", listening: "듣는 중", manual: "직접 넘기기", error: "인식 연결 실패 · 다시 시도 중", idle: "" }[status];

  return (
    <main className="app">
      <header>
        <div className="bar">
          <div className="sec">
            <span className="sec-no">{sec.no}</span>
            <span className="sec-name">{sec.name}</span>
          </div>
          <div className="clock">
            <div className={`clock-now${late ? " late" : ""}`}>{fmt(elapsed)}</div>
            <div className="clock-goal">이 장 목표 {fmt(sec.end)}</div>
          </div>
        </div>
        <div className="steps" style={{ gridTemplateColumns: `repeat(${sections.length}, 1fr)` }}>
          {sections.map((_, i) => {
            const sents = model.sentences.filter((x) => x.si === i);
            const a = sents[0].start, b = sents[sents.length - 1].start + sents[sents.length - 1].len;
            const f = Math.max(0, Math.min(1, (pos - a) / (b - a)));
            return <div className={`step${i === s.si && turnOn ? " last" : ""}`} key={i}><i style={{ width: `${f * 100}%` }} /></div>;
          })}
        </div>
        {/* The space is always kept, so the script does not jump when the line appears. */}
        <div className={`turn${turnOn ? " on" : ""}`} aria-hidden={!turnOn}>
          {cue && (
            <>
              <span className="turn-what">{cue[0]}</span>
              <span className="turn-next">{cue[1]}</span>
            </>
          )}
          {!cue && nextIsNewSection && (
            <>
              <span className="turn-what">이 장 마지막 문장</span>
              <span className="turn-next">끝나면 넘김 → {sections[next.si].no} {sections[next.si].name}</span>
            </>
          )}
        </div>
      </header>

      <section className="stage" ref={stageRef} onClick={onStageClick}>
        {prev && prev.si === s.si && <div className="prev"><Rich text={prev.text} /></div>}
        <div className="cur" ref={curRef}><Spoken text={s.text} said={said} /></div>
        {next && (
          <div>
            {nextIsNewSection && <div className="secbreak">다음 장 · {sections[next.si].no} {sections[next.si].name}</div>}
            <div className="next"><Rich text={next.text} /></div>
          </div>
        )}
        {next2 && !nextIsNewSection && next2.si === s.si && <div className="next2"><Rich text={next2.text} /></div>}
      </section>

      <footer className="foot">
        <button className="nav" aria-label="이전 문장" onClick={() => jump(-1)}>‹</button>
        <div className="mid">
          <button className="qa-go" onClick={() => setQa(true)}>질의응답으로</button>
          <div className="status">
            {statusText}
            <button onClick={() => { stop(); }}>멈춤</button>
          </div>
          <div className="keys">클릭 · 스페이스 · → 다음 &nbsp; ← 이전 &nbsp; Shift 장 단위</div>
        </div>
        <button className="nav" aria-label="다음 문장" onClick={() => jump(1)}>›</button>
      </footer>
    </main>
  );
}
