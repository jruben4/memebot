// Keeps one Whisper process running and feeds it clips one at a time.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { nvidiaLibrary, wantsNvidia } from './nvidia.js';

const SCRIPT = fileURLToPath(new URL('./transcribe.py', import.meta.url));

export class Transcriber {
  constructor({ python = process.env.PYTHON || 'python3', maxWaiting = 20, env = {}, dataDir = '.', gpu = wantsNvidia(), getLibrary = nvidiaLibrary, retryMs = 5000 } = {}) {
    Object.assign(this, { python, maxWaiting, env, dataDir, gpu, getLibrary, retryMs });
    this.device = ''; // "NVIDIA GPU" or "CPU" once it's ready
    this.queue = [];
    this.current = null;
    this.ready = false;
    this.closed = false;
    this.start();
  }

  async start() {
    let library = '';
    if (this.gpu) {
      try {
        library = await this.getLibrary({ dir: this.dataDir, python: this.python });
      } catch (e) {
        this.useCpu(e.message);
      }
      if (this.closed) return;
    }
    const child = spawn(this.python, ['-u', SCRIPT], {
      stdio: ['pipe', 'pipe', 'inherit'],
      // The Discord token has no business in this process.
      env: { ...process.env, ...this.env, DISCORD_TOKEN: '', WHISPER_DEVICE: this.gpu ? 'cuda' : 'cpu', ...(library && { LD_LIBRARY_PATH: [library, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') }) },
    });
    let worked = false;
    this.child = child;
    child.stdin.on('error', () => {}); // the exit handler deals with a dead process
    child.on('error', (e) => console.error(`Could not start Whisper: ${e.message}`));
    createInterface({ input: child.stdout }).on('line', (line) => {
      const msg = JSON.parse(line);
      if (msg.gpuProblem) {
        this.useCpu(msg.gpuProblem);
        return;
      }
      if (msg.ready) {
        this.ready = true;
        worked = true;
        this.device = msg.device;
        console.log(`Whisper is ready on the ${msg.device}`);
      } else {
        this.settle(msg);
      }
      this.next();
    });
    child.once('close', (code, signal) => {
      this.ready = false;
      this.settle({ error: 'Whisper stopped' });
      if (this.closed) return;
      // A bad driver can kill the process outright, before it can say why.
      if (this.gpu && !worked) this.useCpu(`it stopped while starting (${signal ?? `code ${code}`})`);
      // Nothing else kills it this way while the bot is running.
      const why = signal === 'SIGKILL' ? 'ran out of memory. Choose a smaller speech model, or raise the container\'s memory limit'
        : `stopped (${signal ?? `code ${code}`})`;
      console.error(`Whisper ${why}; restarting in ${this.retryMs / 1000} seconds`);
      setTimeout(() => this.closed || this.start(), this.retryMs).unref();
    });
  }

  useCpu(problem) {
    if (!this.gpu) return;
    this.gpu = false; // until the container restarts
    console.error(`Can't use the NVIDIA GPU: ${problem}. Using the CPU instead.`);
  }

  settle({ text = '', error, score = null, rejected = 0 , unsure}) {
    const job = this.current;
    this.current = null;
    job?.resolve({ text, error, score, rejected, unsure, waitMs: job.startedAt - job.queuedAt, workMs: Date.now() - job.startedAt });
  }

  /** Resolves to { text } or { error } or { dropped: true }. Never rejects. */
  transcribe(pcm, owner) {
    return new Promise((resolve) => {
      this.queue.push({ pcm, owner, resolve, queuedAt: Date.now() });
      // Falling behind: old speech is worthless for jokes, so drop the oldest.
      while (this.queue.length > this.maxWaiting) this.queue.shift().resolve({ dropped: true });
      this.next();
    });
  }

  discard(matches) {
    this.queue = this.queue.filter((job) => !matches(job.owner) || job.resolve({ dropped: true }));
  }

  next() {
    if (!this.ready || this.current || !this.queue.length) return;
    this.current = this.queue.shift();
    this.current.startedAt = Date.now();
    this.child.stdin.write(`${this.current.pcm.length}\n`);
    this.child.stdin.write(this.current.pcm);
  }

  close() {
    this.closed = true;
    this.child?.kill();
  }
}
