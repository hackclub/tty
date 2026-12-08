type State = "text" | "esc" | "intermediate" | "csi" | "string";

const MAX_STRING_LENGTH = 4096;
const MAX_SEQUENCE_LENGTH = 256;
const ESC = "\x1b";

const isC1 = (code: number) => code >= 0x80 && code <= 0x9f;
const isStringIntroducer = (ch: string) => ch === "]" || ch === "P" || ch === "_" || ch === "^" || ch === "X";

export function createTuiOutputFilter() {
  let state: State = "text";
  let pending = "";
  let out = "";
  let stringIsOsc = false;
  let stringAfterEsc = false;
  let stringLength = 0;

  const beginString = (osc: boolean) => {
    state = "string";
    pending = "";
    stringIsOsc = osc;
    stringAfterEsc = false;
    stringLength = 0;
  };

  const dropSequence = () => {
    state = "text";
    pending = "";
  };

  const insideSequence = (ch: string, code: number): boolean => {
    if (ch === ESC) {
      state = "esc";
      pending = ESC;
      return false;
    }
    if (code === 0x18 || code === 0x1a) {
      dropSequence();
      return true;
    }
    if (code < 0x20) {
      out += ch;
      return false;
    }
    if (code === 0x7f) return false;
    dropSequence();
    return true;
  };

  const step = (ch: string, code: number): boolean => {
    switch (state) {
      case "text":
        if (ch === ESC) {
          state = "esc";
          pending = ESC;
        } else if (code === 0x9d) beginString(true);
        else if (code === 0x90 || code === 0x98 || code === 0x9e || code === 0x9f) beginString(false);
        else if (!isC1(code)) out += ch;
        return false;
      case "esc":
        if (ch === "]") beginString(true);
        else if (isStringIntroducer(ch)) beginString(false);
        else if (ch === "[") {
          pending += ch;
          state = "csi";
        } else if (code >= 0x20 && code <= 0x2f) {
          pending += ch;
          state = "intermediate";
        } else if (code >= 0x30 && code <= 0x7e) {
          out += pending + ch;
          dropSequence();
        } else return insideSequence(ch, code);
        return false;
      case "intermediate":
        if (code >= 0x20 && code <= 0x2f) {
          pending += ch;
          if (pending.length > MAX_SEQUENCE_LENGTH) dropSequence();
        } else if (code >= 0x30 && code <= 0x7e) {
          if (ch !== "[" && !isStringIntroducer(ch)) out += pending + ch;
          dropSequence();
        } else return insideSequence(ch, code);
        return false;
      case "csi":
        if (code >= 0x20 && code <= 0x3f) {
          pending += ch;
          if (pending.length > MAX_SEQUENCE_LENGTH) dropSequence();
        } else if (code >= 0x40 && code <= 0x7e) {
          out += pending + ch;
          dropSequence();
        } else return insideSequence(ch, code);
        return false;
      case "string":
        stringLength++;
        if (stringAfterEsc) {
          stringAfterEsc = false;
          if (ch === "\\") {
            state = "text";
            return false;
          }
          state = "esc";
          pending = ESC;
          return true;
        }
        if (ch === ESC) stringAfterEsc = true;
        else if (code === 0x9c || code === 0x18 || code === 0x1a || (stringIsOsc && code === 0x07)) state = "text";
        else if (stringLength > MAX_STRING_LENGTH) state = "text";
        return false;
    }
  };

  return (chunk: string): string => {
    out = "";
    for (const ch of chunk) {
      const code = ch.codePointAt(0)!;
      while (step(ch, code));
    }
    return out;
  };
}
