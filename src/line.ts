export interface Span {
  from: number;
  to: number;
}

export interface Line {
  value: string;
  number: number;
  text: Span;
  raw: Span;
}

export class MaterialError extends Error {
  constructor(readonly code: string, readonly offset: number, readonly line: number, text: string) {
    super(text);
  }
}

export function demand(ok: unknown, code: string, at: number, line: number, message: string): asserts ok {
  if (!ok) throw new MaterialError(code,at,line,message);
}

const utf8 = new TextDecoder("utf-8", {fatal:true,ignoreBOM:true});

export class Lines {
  private readonly buffer: Buffer;
  private start = 0;
  private length = 0;
  private position = 0;
  private row = 1;
  private pendingCr = false;
  private finished = false;

  constructor(maximum = 16384) {
    if (!Number.isInteger(maximum) || maximum < 16 || maximum > 65536) throw new RangeError("invalid line limit");
    this.buffer = Buffer.alloc(maximum);
  }

  get offset() {
    return this.position;
  }

  get number() {
    return this.row;
  }

  private fail(code: string, at: number, message: string): never {
    this.finished = true;
    throw new MaterialError(code,at,this.row,message);
  }

  private emit(consume: (line:Line)=>void): void {
    const raw = {from:this.start,to:this.position};
    const text = {from:this.start,to:this.start+this.length};
    let value: string;
    try {
      value = utf8.decode(this.buffer.subarray(0,this.length));
    } catch {
      this.fail("utf8",this.start,"字幕行包含无效 UTF-8");
    }
    if (this.row === 1 && value.startsWith("\ufeff")) {
      value = value.slice(1);
      text.from += 3;
    }
    const number = this.row++;
    this.start = this.position;
    this.length = 0;
    consume({value,number,text,raw});
  }

  push(chunk:Uint8Array, consume:(line:Line)=>void): void {
    demand(!this.finished,"scanner",this.position,this.row,"字幕流已关闭");
    try {
      for(const byte of chunk) {
        const at = this.position++;
        if(this.pendingCr) {
          if(byte !== 10) this.fail("line_end",at-1,"CR 后须有 LF");
          this.pendingCr = false;
          this.emit(consume);
        } else if(byte === 10) {
          this.emit(consume);
        } else if(byte === 13) {
          this.pendingCr = true;
        } else {
          if(byte < 32 && byte !== 9) this.fail("control",at,"字幕含控制字节");
          if(this.length === this.buffer.length) this.fail("line_limit",at,"字幕行超过容量上限");
          this.buffer[this.length++] = byte;
        }
      }
    } catch (error) {
      this.finished = true;
      throw error;
    }
  }

  finish(consume:(line:Line)=>void): void {
    demand(!this.finished,"scanner",this.position,this.row,"字幕流已关闭");
    this.finished = true;
    if(this.pendingCr) this.fail("line_end",this.position-1,"文件在行结束符内中断");
    if(this.length) this.emit(consume);
  }
}

export function near(line: Line,code: string,ok: unknown,message: string): asserts ok {
  demand(ok,code,line.text.from,line.number,message);
}

export function spanOverlap(a: Span,b: Span) {
  return a.from < b.to && b.from < a.to;
}
