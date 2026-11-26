import { StringDecoder } from "node:string_decoder";

export class LineDecoder {
  private buf = "";
  private utf8 = new StringDecoder("utf8");

  push(chunk: Buffer | string): string[] {
    this.buf += typeof chunk === "string" ? chunk : this.utf8.write(chunk);
    const lines = this.buf.split("\n");
    this.buf = lines.pop() ?? "";
    return lines.filter((l) => l.trim().length > 0);
  }
}

export function encodeLine(msg: unknown): string {
  return JSON.stringify(msg) + "\n";
}
