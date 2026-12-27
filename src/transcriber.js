// Keeps one Whisper process running and feeds it clips one at a time.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./transcribe.py', import.meta.url));

export class Transcriber {
  constructor({ python = process.env.PYTHON || 'python3', maxWaiting = 20, env = {} } = {}) {
    Object.assign(this, { python, maxWaiting, env });
    this.queue = [];
    this.current = null;
    this.ready = false;
    this.closed = false;
    this.start();
  }

  start() {
    const child = spawn(this.python, ['-u', SCRIPT], {
      stdio: ['pipe', 'pipe', 'inherit'],
      // The Discord token has no business in this process.
      env: { ...process.env, ...this.env, DISCORD_TOKEN: '' },
    });
    this.child = child;
    child.stdin.on('error', () => {}); // the exit handler deals with a dead process
    child.on('error', (e) => console.error(`Could not start Whisper: ${e.message}`));
    createInterface({ input: child.stdout }).on('line', (line) => {
      const msg = JSON.parse(line);
      if (msg.ready) {
        this.ready = true;
        console.log('Whisper is ready');
      } else {
        this.settle(msg);
      }
      this.next();
    });
    child.once('close', (code) => {
      this.ready = false;
      this.settle({ error: 'Whisper stopped' });
      if (this.closed) return;
      console.error(`Whisper stopped (code ${code}); restarting in 5 seconds`);
      setTimeout(() => this.closed || this.start(), 5000).unref();
    });
  }

  settle({ text = '', error, score = null, rejected = 0 }) {
    const job = this.current;
    this.current = null;
    job?.resolve({ text, error, score, rejected, waitMs: job.startedAt - job.queuedAt, workMs: Date.now() - job.startedAt });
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
    this.child.kill();
  }
}
