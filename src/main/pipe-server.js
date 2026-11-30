'use strict';

const net = require('net');

const PIPE_PATH = '\\\\.\\pipe\\feed_naiwa';
const MAX_BUFFER_BYTES = 64 * 1024;

function toOptionalInt(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return null;
  }
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function parseTriggerLine(rawLine) {
  const cleaned = String(rawLine || '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) return null;

  const data = JSON.parse(cleaned);
  if (!data || typeof data.targetPath !== 'string' || !data.targetPath.trim()) {
    return null;
  }

  const cursorX = toOptionalInt(data.cursorX);
  const cursorY = toOptionalInt(data.cursorY);

  return {
    targetPath: data.targetPath.trim(),
    cursorX,
    cursorY,
  };
}

class PipeServer {
  constructor({ pipePath = PIPE_PATH, onTrigger, onError } = {}) {
    this.pipePath = pipePath;
    this.onTrigger = typeof onTrigger === 'function' ? onTrigger : () => {};
    this.onError = typeof onError === 'function' ? onError : () => {};
    this.server = null;
    this.sockets = new Set();
    this._listening = false;
  }

  isListening() {
    return this._listening;
  }

  start() {
    if (this.server) {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => {
        this._handleConnection(socket);
      });

      this.server = server;

      const onInitialError = (err) => {
        this.server = null;
        this._listening = false;
        reject(err);
      };

      server.once('error', onInitialError);

      server.listen(this.pipePath, () => {
        server.removeListener('error', onInitialError);
        this._listening = true;

        server.on('error', (err) => {
          this.onError(err);
        });

        server.on('close', () => {
          this._listening = false;
        });

        resolve();
      });
    });
  }

  _handleConnection(socket) {
    this.sockets.add(socket);
    socket.setEncoding('utf8');
    let buffer = '';

    const processLine = (line) => {
      try {
        const parsed = parseTriggerLine(line);
        if (parsed) {
          this.onTrigger(parsed);
        }
      } catch (err) {
        this.onError(new Error(`Failed to parse pipe message: ${err.message}`));
      }
    };

    socket.on('data', (chunk) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer, 'utf8') > MAX_BUFFER_BYTES) {
        this.onError(new Error('Pipe message exceeded maximum buffer size'));
        socket.destroy();
        return;
      }

      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        processLine(line);
        newlineIdx = buffer.indexOf('\n');
      }
    });

    socket.on('end', () => {
      if (buffer.trim()) {
        processLine(buffer);
      }
      buffer = '';
    });

    socket.on('error', (err) => {
      // Ignore normal abrupt client disconnects after sending payload
      if (err && err.code !== 'ECONNRESET' && err.code !== 'EPIPE') {
        this.onError(err);
      }
    });

    socket.on('close', () => {
      this.sockets.delete(socket);
    });
  }

  stop() {
    return new Promise((resolve) => {
      for (const socket of this.sockets) {
        try {
          socket.destroy();
        } catch {
          // ignore
        }
      }
      this.sockets.clear();

      if (!this.server) {
        this._listening = false;
        resolve();
        return;
      }

      const srv = this.server;
      this.server = null;
      this._listening = false;

      try {
        srv.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }
}

function createPipeServer(options) {
  return new PipeServer(options);
}

module.exports = {
  PIPE_PATH,
  PipeServer,
  createPipeServer,
  parseTriggerLine,
};
