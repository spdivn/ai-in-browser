export class LineDecoder {
  private buf = "";

  push(chunk: Buffer | string): string[] {
    this.buf += chunk.toString();
    const lines = this.buf.split("\n");
    this.buf = lines.pop() ?? "";
    return lines.filter((l) => l.trim().length > 0);
  }
}

export function encodeLine(msg: unknown): string {
  return JSON.stringify(msg) + "\n";
}
