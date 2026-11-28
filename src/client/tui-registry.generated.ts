export type TuiEntry = { name: string; summary: string; url: string; requiresAuth?: boolean };

export const TUIS: TuiEntry[] = [
  {
    "name": "hello",
    "summary": "a minimal wasi tui example",
    "url": "/tuis/hello/hello.wasm"
  },
  {
    "name": "submit",
    "summary": "draft a ysws project submission",
    "url": "/tuis/submit/submit.wasm",
    "requiresAuth": true
  }
];
