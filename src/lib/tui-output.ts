type State = "text" | "esc" | "csi" | "string";

const MAX_STRING_LENGTH = 4096;
const ESC = "\x1b";

const isC1 = (code: number) => code >= 0x80 && code <= 0x9f;

export function createTuiOutputFilter() {
  let state: State = "text";
  let stringIsOsc = false;
  let stringAfterEsc = false;
  let stringLength = 0;

  const beginString = (osc: boolean) => {
    state = "string";
    stringIsOsc = osc;
    stringAfterEsc = false;
    stringLength = 0;
  };

  return (chunk: string): string => {
    let out = "";
    for (const ch of chunk) {
      const code = ch.codePointAt(0)!;
      switch (state) {
        case "text":
          if (ch === ESC) state = "esc";
          else if (code === 0x9d) beginString(true);
          else if (code === 0x90 || code === 0x98 || code === 0x9e || code === 0x9f) beginString(false);
          else if (!isC1(code)) out += ch;
          break;
        case "esc":
          if (ch === "]") beginString(true);
          else if (ch === "P" || ch === "_" || ch === "^" || ch === "X") beginString(false);
          else if (ch === "[") {
            out += ESC + ch;
            state = "csi";
          } else if (ch === ESC) {
            state = "esc";
          } else if (isC1(code)) {
            state = "text";
          } else {
            out += ESC + ch;
            state = "text";
          }
          break;
        case "csi":
          if (ch === ESC) state = "esc";
          else if (!isC1(code)) {
            out += ch;
            if (code >= 0x40 && code <= 0x7e) state = "text";
          }
          break;
        case "string":
          stringLength++;
          if (stringAfterEsc) {
            stringAfterEsc = false;
            if (ch === "\\") state = "text";
            else if (ch === ESC) stringAfterEsc = true;
            else {
              state = "esc";
              if (ch === "]") beginString(true);
              else if (ch === "P" || ch === "_" || ch === "^" || ch === "X") beginString(false);
              else if (ch === "[") {
                out += ESC + ch;
                state = "csi";
              } else if (!isC1(code)) {
                out += ESC + ch;
                state = "text";
              } else state = "text";
            }
          } else if (ch === ESC) stringAfterEsc = true;
          else if (code === 0x9c || code === 0x18 || code === 0x1a || (stringIsOsc && code === 0x07)) state = "text";
          else if (stringLength > MAX_STRING_LENGTH) state = "text";
          break;
      }
    }
    return out;
  };
}
