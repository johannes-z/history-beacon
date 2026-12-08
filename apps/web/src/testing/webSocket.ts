/** A WebSocket whose server side the test drives. */
export class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  closedWith: number | null = null;
  sent: string[] = [];
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readyState = 0;
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }
  /** The server side of the handshake completes. */
  accept() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  send(data: string) {
    this.sent.push(data);
  }
  close(code = 1000) {
    this.closedWith = code;
    this.readyState = 3;
    this.onclose?.();
  }
}

/** Replaces the global WebSocket; returns the function that restores it. */
export function installFakeWebSocket(): () => void {
  const original = globalThis.WebSocket;
  Object.defineProperty(globalThis, "WebSocket", {
    value: FakeWebSocket,
    configurable: true,
    writable: true,
  });
  return () => {
    Object.defineProperty(globalThis, "WebSocket", {
      value: original,
      configurable: true,
      writable: true,
    });
    FakeWebSocket.instances = [];
  };
}
