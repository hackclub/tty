import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const output = fileURLToPath(new URL("submit.wat", import.meta.url));
const lines = [];
const emit = (...text) => lines.push(...text);

const LINE = 0x1000;
const ANSWERS = 0x2000;
const LENS = 0x4000;
const VAL = 0x5000;
const INTS = 0x6000;
const PROFILE = 0x7000;
const SIZE = 0x2f00;

let dataOffset = 0x8000;
const data = [];

function watString(bytes) {
  let out = "";
  for (const byte of bytes) {
    if (byte === 34) out += '\\"';
    else if (byte === 92) out += "\\\\";
    else if (byte === 10) out += "\\n";
    else if (byte === 13) out += "\\r";
    else if (byte === 9) out += "\\t";
    else if (byte >= 32 && byte <= 126) out += String.fromCharCode(byte);
    else out += `\\${byte.toString(16).padStart(2, "0")}`;
  }
  return out;
}

function str(text) {
  const bytes = Buffer.from([...Buffer.from(text, "utf8")].flatMap((b) => (b === 10 ? [13, 10] : [b])));
  const ptr = dataOffset;
  dataOffset += bytes.length;
  data.push(`  (data (i32.const ${ptr}) "${watString(bytes)}")`);
  return { ptr, len: bytes.length };
}

const IDENTITY = 3;
const fields = [
  { label: "First Name", valid: "nonblank" },
  { label: "Last Name", valid: "nonblank" },
  { label: "Email", valid: "email" },
  { label: "Project name", valid: "nonblank" },
  { label: "Description", valid: "nonblank" },
  { label: "Screenshot", valid: "screenshot" },
  { label: "Code URL", valid: "url" },
  { label: "Playable URL", valid: "url" },
  { label: "Hackatime project name(s)", valid: "nonblank" },
  { label: "Hours claimed", valid: "hours" },
  { label: "Justification - Specific Technical Features", valid: "nonblank" },
];
const FIELD_COUNT = fields.length;
const FORM_COUNT = FIELD_COUNT - IDENTITY;

const s = {
  altOn: str("\x1b[?1049h"),
  altOff: str("\x1b[?1049l"),
  hideCursor: str("\x1b[?25l"),
  showCursor: str("\x1b[?25h"),
  clear: str("\x1b[2J\x1b[H"),
  bold: str("\x1b[1m"),
  red: str("\x1b[31m"),
  green: str("\x1b[32m"),
  reset: str("\x1b[0m"),
  csi: str("\x1b["),
  semi: str(";"),
  H: str("H"),
  dash: str("-"),
  pipe: str("|"),
  plus: str("+"),
  progressSuffix: str(" ok"),
  slash: str("/"),
  lbracket: str("["),
  rbracket: str("]"),
  preview: str(" preview "),

  fgReset: str("\x1b[39m"),
  bg: str("\x1b[48;2;22;22;23m"),
  markerOn: str("> "),
  markerOff: str("  "),
  bangSpace: str("! "),
  dotSpace: str(". "),
  colonSpace: str(": "),
  none: str("<none>"),
  n8: str("8"),
  newline: str("\n"),
  title: str("\nsubmission draft\n================\n\n"),
  checklist: str("\nchecklist\n=========\n[ ] code url: public repo, readme, multiple commits\n[ ] playable url: works without building from source\n[ ] screenshot: still image, not a gif or video\n[ ] hours: proportional to the work\n\nopen this to submit, your name, email and address come from Hack Club Auth:\nhttps://tty.hackclub.com/api/submit\n"),
  header: str("ysws submission draft"),
  headerSub: str("draft only, nothing is uploaded or saved"),
  footer1: str("keys: up/down move, enter edit, d draft, q quit"),
  footer2: str("esc cancels edit"),
  draftFooter: str("d back, q quit"),
  ok: str("ok"),
  required: str("error: this field is required."),
  email: str("error: enter an email like name@example.com."),
  dateFmt: str("error: use yyyy-mm-dd."),
  age13: str("error: the minimum age is 13."),
  urlScheme: str("error: use an http:// or https:// url."),
  urlPublic: str("error: the url needs a public domain and no credentials."),
  screenshotHttps: str("error: screenshot must be an https url."),
  screenshotPublic: str("error: screenshot must be a public https image url."),
  screenshotExt: str("error: screenshot must be webp, png, jpg, jpeg, avif, heic or heif."),
  hours: str("error: enter hours as a number greater than 0."),
  shortRequired: str("required"),
  shortEmail: str("email"),
  shortDate: str("date"),
  shortAge13: str("age 13"),
  shortUrlScheme: str("url scheme"),
  shortUrlPublic: str("url"),
  shortScreenshotHttps: str("https"),
  shortScreenshotPublic: str("url"),
  shortScreenshotExt: str("image"),
  shortHours: str("hours"),
  https: str("https://"),
  http: str("http://"),
  localhost: str("localhost"),
  loopback: str("127.0.0.1"),
  lan192: str("192.168."),
  lan10: str("10."),
  linkLocal: str("169.254."),
  unspecified: str("0.0.0.0"),
  extWebp: str("webp"),
  extPng: str("png"),
  extJpg: str("jpg"),
  extJpeg: str("jpeg"),
  extAvif: str("avif"),
  extHeic: str("heic"),
  extHeif: str("heif"),
  home: str("\x1b[H"),
  colon: str(":"),
  hash: str("#"),
  dot: str("."),
  underscore: str("_"),
  bgSel: str("\x1b[48;5;24m"),
  bgReset: str("\x1b[49m"),
  band: str("\x1b[48;5;24m"),
  cyan: str("\x1b[36m"),
  magenta: str("\x1b[35m"),
  white: str("\x1b[37m"),
  cyanB: str("\x1b[1;36m"),
  magentaB: str("\x1b[1;35m"),
  greenB: str("\x1b[1;32m"),
  yellowB: str("\x1b[1;33m"),
  redB: str("\x1b[1;31m"),
  whiteB: str("\x1b[1;37m"),
  dim: str("\x1b[90m"),
  bgGreen: str("\x1b[48;5;46m"),
  bgYellow: str("\x1b[48;5;226m"),
  bgRed: str("\x1b[48;5;196m"),
  titleBand: str(" submit "),
  subtitle: str("ysws submission draft"),
  metricsTitle: str(" metrics "),
  historyTitle: str(" history "),
  hcaTitle: str(" hca "),
  guideTitle: str(" guide "),
  scale: str("0  50  100%"),
  identityLab: str("identity "),
  fieldsLab: str(" fields "),
  guideLab: str(" guide "),
  spaceColon: str(": "),
  okSuffix: str(" ok"),
  progressLab: str("progress "),
  legend: str("\x1b[1;36m[up/down]\x1b[0m move \x1b[1;32m[enter]\x1b[0m edit \x1b[1;35m[d]\x1b[0m draft \x1b[1;33m[q]\x1b[0m quit"),
  draftLegend: str("\x1b[1;35m[d]\x1b[0m back \x1b[1;33m[q]\x1b[0m quit"),
  note: str("no data is uploaded"),
  firstLab: str("first: "),
  lastLab: str("last: "),
  emailLab: str("email: "),
  checkOn: str("[x] "),
  checkOff: str("[ ] "),
  bang: str("!"),
  chipLegend: str(" ok valid  [! required]"),
  draftHeader: str(" submission draft "),
  guideItems: [str("public repo"), str("playable url"), str("still image"), str("hours")],
  barOn: str("="),
  barOff: str("-"),
  valid: str("valid"),
  errorLab: str("error: "),
  readyTitle: str(" ready "),
  detailTitle: str(" detail "),
  statusTitle: str(" status "),
  issuesTitle: str(" issues "),
  fieldsTitle: str(" fields "),
  okChip: str("[ok]"),
  badChip: str("[!]"),
  requiredNote: str(" [!] required"),
  hintLab: str("hint: "),
  identityShort: str("first: "),
};

const labels = fields.map((field) => str(field.label));
const shortLabels = ["name", "description", "screenshot", "code url", "play url", "hackatime", "hours", "technical"].map((text) => str(text));
const hints = [
  "name your project",
  "what it does and who it helps",
  "png, jpg, webp or avif url",
  "public repo with a readme",
  "runs without a build step",
  "match your hackatime logs",
  "a positive number of hours",
  "explain the hard parts",
].map((text) => str(text));

function callStr(value) {
  return `(call $puts (i32.const ${value.ptr}) (i32.const ${value.len}))`;
}

function callFail(full, short) {
  return `(call $fail (i32.const ${full.ptr}) (i32.const ${full.len}) (i32.const ${short.ptr}) (i32.const ${short.len}))`;
}

emit("(module");
emit(`  (import "wasi_snapshot_preview1" "fd_write" (func $fd_write (param i32 i32 i32 i32) (result i32)))`);
emit(`  (import "wasi_snapshot_preview1" "fd_read" (func $fd_read (param i32 i32 i32 i32) (result i32)))`);
emit(`  (import "wasi_snapshot_preview1" "proc_exit" (func $proc_exit (param i32)))`);
emit(`  (import "wasi_snapshot_preview1" "clock_time_get" (func $clock_time_get (param i32 i64 i32) (result i32)))`);
emit(`  (import "env" "memory" (memory 1))`);
emit(`  (import "env" "tui_size" (func $tui_size (param i32)))`);
emit(`  (import "env" "profile" (func $profile (param i32)))`);
emit(`  (global $lineLen (mut i32) (i32.const 0))`);
emit(`  (global $errPtr (mut i32) (i32.const 0))`);
emit(`  (global $errLen (mut i32) (i32.const 0))`);
emit(`  (global $shortPtr (mut i32) (i32.const 0))`);
emit(`  (global $shortLen (mut i32) (i32.const 0))`);
emit(`  (global $labPtr (mut i32) (i32.const 0))`);
emit(`  (global $labLen (mut i32) (i32.const 0))`);
emit(`  (global $needAgeJust (mut i32) (i32.const 0))`);
emit(`  (global $started (mut i32) (i32.const 0))`);
emit(`  (global $cols (mut i32) (i32.const 80))`);
emit(`  (global $rows (mut i32) (i32.const 24))`);
emit(`  (global $view (mut i32) (i32.const 8))`);
emit(`  (global $leftW (mut i32) (i32.const 60))`);
emit(`  (global $midW (mut i32) (i32.const 40))`);
emit(`  (global $rightW (mut i32) (i32.const 30))`);
emit(`  (global $tick (mut i32) (i32.const 0))`);
emit(`  (global $idOk (mut i32) (i32.const 0))`);
emit(`  (global $guideOk (mut i32) (i32.const 0))`);
emit(`  (global $mode (mut i32) (i32.const 0))`);
emit(`  (global $sel (mut i32) (i32.const ${IDENTITY}))`);
emit(`  (global $top (mut i32) (i32.const ${IDENTITY}))`);
emit(`  (global $escState (mut i32) (i32.const 0))`);
emit(`  (global $dirty (mut i32) (i32.const 0))`);
emit(`  (global $editLen (mut i32) (i32.const 0))`);
emit(`  (global $okCount (mut i32) (i32.const 0))`);
emit(`  (global $quitting (mut i32) (i32.const 0))`);

emit(`  (func $puts (param $p i32) (param $n i32)
     (i32.store (i32.const 0) (local.get $p))
     (i32.store (i32.const 4) (local.get $n))
     (drop (call $fd_write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 8)))
   )`);

emit(`  (func $putc (param $b i32)
     (i32.store8 (i32.const 2304) (local.get $b))
     (i32.store (i32.const 0) (i32.const 2304))
     (i32.store (i32.const 4) (i32.const 1))
     (drop (call $fd_write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 8)))
   )`);

emit(`  (func $spaces (param $n i32)
     (local $i i32)
     (block $done
       (loop $l
         (if (i32.ge_u (local.get $i) (local.get $n))
           (then (br $done))
         )
         (call $putc (i32.const 32))
         (local.set $i (i32.add (local.get $i) (i32.const 1)))
         (br $l)
       )
     )
   )`);

emit(`  (func $paintBackground
      (local $i i32)
      ${callStr(s.bg)}
      ${callStr(s.clear)}
      (block $done
        (loop $l
          (if (i32.ge_u (local.get $i) (global.get $rows))
            (then (br $done))
          )
          (call $spaces (i32.sub (global.get $cols) (i32.const 1)))
          ${callStr(s.newline)}
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $l)
        )
      )
    )`);

emit(`  (func $goto (param $r i32) (param $c i32)
     ${callStr(s.csi)}
     (call $putInt (local.get $r))
     ${callStr(s.semi)}
     (call $putInt (local.get $c))
     ${callStr(s.H)}
   )`);

emit(`  (func $hline (param $n i32)
     (local $i i32)
     (block $done
       (loop $l
         (if (i32.ge_u (local.get $i) (local.get $n))
           (then (br $done))
         )
         (call $putc (i32.const 45))
         (local.set $i (i32.add (local.get $i) (i32.const 1)))
         (br $l)
       )
     )
   )`);

emit(`  (func $boxTop (param $row i32) (param $col i32) (param $width i32)
     (call $goto (local.get $row) (local.get $col))
     ${callStr(s.plus)}
     (call $hline (i32.sub (local.get $width) (i32.const 2)))
     ${callStr(s.plus)}
   )`);

emit(`  (func $printLimit (param $p i32) (param $n i32) (param $max i32) (result i32)
     (local $k i32)
     (if (i32.lt_s (local.get $max) (i32.const 0))
       (then (local.set $max (i32.const 0)))
     )
     (if (i32.gt_u (local.get $n) (local.get $max))
       (then (local.set $n (local.get $max)))
     )
     (block $done
       (loop $l
         (if (i32.ge_u (local.get $k) (local.get $n))
           (then (br $done))
         )
         (call $putc (i32.load8_u (i32.add (local.get $p) (local.get $k))))
         (local.set $k (i32.add (local.get $k) (i32.const 1)))
         (br $l)
       )
     )
     (local.get $k)
   )`);

emit(`  (func $putInt (param $v i32)
     (local $x i32) (local $i i32) (local $n i32)
     (local.set $x (local.get $v))
     (if (i32.eqz (local.get $x))
       (then
         (call $putc (i32.const 48))
         (return)
       )
     )
     (block $digitsDone
       (loop $digits
         (if (i32.eqz (local.get $x))
           (then (br $digitsDone))
         )
         (i32.store8 (i32.add (i32.const ${INTS}) (local.get $i)) (i32.add (i32.const 48) (i32.rem_u (local.get $x) (i32.const 10))))
         (local.set $i (i32.add (local.get $i) (i32.const 1)))
         (local.set $x (i32.div_u (local.get $x) (i32.const 10)))
         (br $digits)
       )
     )
     (local.set $n (local.get $i))
     (loop $out
       (if (i32.eqz (local.get $i))
         (then (return))
       )
       (local.set $i (i32.sub (local.get $i) (i32.const 1)))
       (call $putc (i32.load8_u (i32.add (i32.const ${INTS}) (local.get $i))))
       (br $out)
     )
     (drop (local.get $n))
   )`);

emit(`  (func $putNum2 (param $v i32)
     (if (i32.lt_u (local.get $v) (i32.const 10))
       (then (call $putc (i32.const 32)))
     )
     (call $putInt (local.get $v))
   )`);

emit(`  (func $put2 (param $v i32)
      (if (i32.lt_u (local.get $v) (i32.const 10))
        (then (call $putc (i32.const 48)))
      )
      (call $putInt (local.get $v))
    )`);

emit(`  (func $printClock
      (local $sec i64) (local $t i64)
      (drop (call $clock_time_get (i32.const 0) (i64.const 0) (i32.const 56)))
      (local.set $sec (i64.div_u (i64.load (i32.const 56)) (i64.const 1000000000)))
      (local.set $t (i64.rem_u (local.get $sec) (i64.const 86400)))
      (call $put2 (i32.wrap_i64 (i64.div_u (local.get $t) (i64.const 3600))))
      ${callStr(s.colon)}
      (call $put2 (i32.wrap_i64 (i64.rem_u (i64.div_u (local.get $t) (i64.const 60)) (i64.const 60))))
      ${callStr(s.colon)}
      (call $put2 (i32.wrap_i64 (i64.rem_u (local.get $t) (i64.const 60))))
    )`);

emit(`  (func $gauge (param $filled i32) (param $total i32) (param $width i32) (param $color i32)
      (local $n i32) (local $i i32)
      (if (i32.le_s (local.get $total) (i32.const 0))
        (then (local.set $total (i32.const 1)))
      )
      (local.set $n (i32.div_u (i32.mul (local.get $filled) (local.get $width)) (local.get $total)))
      (if (i32.gt_u (local.get $n) (local.get $width))
        (then (local.set $n (local.get $width)))
      )
      ${callStr(s.lbracket)}
      (if (i32.eq (local.get $color) (i32.const 1))
        (then ${callStr(s.cyan)})
        (else (if (i32.eq (local.get $color) (i32.const 2))
          (then ${callStr(s.green)})
          (else ${callStr(s.magenta)})
        ))
      )
      (block $fillDone
        (loop $fill
          (if (i32.ge_u (local.get $i) (local.get $n))
            (then (br $fillDone))
          )
          ${callStr(s.barOn)}
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $fill)
        )
      )
      ${callStr(s.dim)}
      (block $restDone
        (loop $rest
          (if (i32.ge_u (local.get $i) (local.get $width))
            (then (br $restDone))
          )
          ${callStr(s.barOff)}
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $rest)
        )
      )
      ${callStr(s.fgReset)}
      ${callStr(s.rbracket)}
    )`);

emit(`  (func $printSlice (param $p i32) (param $n i32) (param $start i32) (param $max i32) (result i32)
      (local $i i32) (local $k i32)
      (if (i32.ge_u (local.get $start) (local.get $n))
        (then (return (i32.const 0)))
      )
      (block $skipDone
        (loop $skip
          (if (i32.ge_u (local.get $i) (local.get $start))
            (then (br $skipDone))
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $skip)
        )
      )
      (block $outDone
        (loop $out
          (if (i32.or (i32.ge_u (local.get $k) (local.get $max)) (i32.ge_u (local.get $i) (local.get $n)))
            (then (br $outDone))
          )
          (call $putc (i32.load8_u (i32.add (local.get $p) (local.get $i))))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (local.set $k (i32.add (local.get $k) (i32.const 1)))
          (br $out)
        )
      )
      (local.get $k)
    )`);

emit(`  (func $setAnswer (param $idx i32) (param $p i32) (param $n i32)
     (local $dst i32) (local $i i32) (local $len i32)
     (local.set $dst (i32.add (i32.const ${ANSWERS}) (i32.mul (local.get $idx) (i32.const 256))))
     (local.set $len (local.get $n))
     (if (i32.gt_u (local.get $len) (i32.const 255))
       (then (local.set $len (i32.const 255)))
     )
     (i32.store (i32.add (i32.const ${LENS}) (i32.mul (local.get $idx) (i32.const 4))) (local.get $len))
     (block $done
       (loop $l
         (if (i32.ge_u (local.get $i) (local.get $len))
           (then (br $done))
         )
         (i32.store8 (i32.add (local.get $dst) (local.get $i)) (i32.load8_u (i32.add (local.get $p) (local.get $i))))
         (local.set $i (i32.add (local.get $i) (i32.const 1)))
         (br $l)
       )
     )
   )`);

emit(`  (func $fail (param $p i32) (param $n i32) (param $sp i32) (param $sn i32) (result i32)
     (global.set $errPtr (local.get $p))
     (global.set $errLen (local.get $n))
     (global.set $shortPtr (local.get $sp))
     (global.set $shortLen (local.get $sn))
     (i32.const 0)
   )`);

emit(`  (func $isBlank (result i32)
     (local $i i32) (local $b i32)
     (loop $l
       (if (i32.ge_u (local.get $i) (global.get $lineLen))
         (then (return (i32.const 1)))
       )
       (local.set $b (i32.load8_u (i32.add (i32.const ${VAL}) (local.get $i))))
       (if (i32.gt_u (local.get $b) (i32.const 32))
         (then (return (i32.const 0)))
       )
       (local.set $i (i32.add (local.get $i) (i32.const 1)))
       (br $l)
     )
     (i32.const 1)
   )`);

emit(`  (func $validNonBlank (result i32)
     (if (call $isBlank)
       (then (return ${callFail(s.required, s.shortRequired)}))
     )
     (i32.const 1)
   )`);

emit(`  (func $validOptional (result i32)
     (i32.const 1)
   )`);

emit(`  (func $validAgeJust (result i32)
     (if (global.get $needAgeJust)
       (then (return (call $validNonBlank)))
     )
     (i32.const 1)
   )`);

emit(`  (func $startsWith (param $p i32) (param $n i32) (param $sp i32) (param $sn i32) (result i32)
     (local $i i32)
     (if (i32.lt_u (local.get $n) (local.get $sn))
       (then (return (i32.const 0)))
     )
     (loop $l
       (if (i32.ge_u (local.get $i) (local.get $sn))
         (then (return (i32.const 1)))
       )
       (if (i32.ne
         (i32.load8_u (i32.add (local.get $p) (local.get $i)))
         (i32.load8_u (i32.add (local.get $sp) (local.get $i))))
         (then (return (i32.const 0)))
       )
       (local.set $i (i32.add (local.get $i) (i32.const 1)))
       (br $l)
     )
     (i32.const 0)
   )`);

emit(`  (func $endsWithCI (param $p i32) (param $n i32) (param $sp i32) (param $sn i32) (result i32)
     (local $i i32) (local $a i32) (local $b i32)
     (if (i32.lt_u (local.get $n) (local.get $sn))
       (then (return (i32.const 0)))
     )
     (loop $l
       (if (i32.ge_u (local.get $i) (local.get $sn))
         (then (return (i32.const 1)))
       )
       (local.set $a (i32.load8_u (i32.add (local.get $p) (i32.add (i32.sub (local.get $n) (local.get $sn)) (local.get $i)))))
       (local.set $b (i32.load8_u (i32.add (local.get $sp) (local.get $i))))
       (if (i32.and (i32.ge_u (local.get $a) (i32.const 65)) (i32.le_u (local.get $a) (i32.const 90)))
         (then (local.set $a (i32.add (local.get $a) (i32.const 32))))
       )
       (if (i32.and (i32.ge_u (local.get $b) (i32.const 65)) (i32.le_u (local.get $b) (i32.const 90)))
         (then (local.set $b (i32.add (local.get $b) (i32.const 32))))
       )
       (if (i32.ne (local.get $a) (local.get $b))
         (then (return (i32.const 0)))
       )
       (local.set $i (i32.add (local.get $i) (i32.const 1)))
       (br $l)
     )
     (i32.const 0)
   )`);

emit(`  (func $validEmail (result i32)
     (local $i i32) (local $at i32) (local $dot i32) (local $b i32)
     (if (call $isBlank)
       (then (return ${callFail(s.required, s.shortRequired)}))
     )
     (local.set $at (i32.const -1))
     (block $atDone
       (loop $findAt
         (if (i32.ge_u (local.get $i) (global.get $lineLen))
           (then (br $atDone))
         )
         (local.set $b (i32.load8_u (i32.add (i32.const ${VAL}) (local.get $i))))
         (if (i32.eq (local.get $b) (i32.const 64))
           (then
             (local.set $at (local.get $i))
             (br $atDone)
           )
         )
         (local.set $i (i32.add (local.get $i) (i32.const 1)))
         (br $findAt)
       )
     )
     (if (i32.lt_s (local.get $at) (i32.const 1))
       (then (return ${callFail(s.email, s.shortEmail)}))
     )
     (local.set $i (i32.add (local.get $at) (i32.const 1)))
     (local.set $dot (i32.const -1))
     (block $dotDone
       (loop $findDot
         (if (i32.ge_u (local.get $i) (global.get $lineLen))
           (then (br $dotDone))
         )
         (local.set $b (i32.load8_u (i32.add (i32.const ${VAL}) (local.get $i))))
         (if (i32.eq (local.get $b) (i32.const 46))
           (then
             (local.set $dot (local.get $i))
             (br $dotDone)
           )
         )
         (local.set $i (i32.add (local.get $i) (i32.const 1)))
         (br $findDot)
       )
     )
     (if (i32.or
       (i32.lt_s (local.get $dot) (i32.const 0))
       (i32.ge_u (local.get $dot) (i32.sub (global.get $lineLen) (i32.const 2))))
       (then (return ${callFail(s.email, s.shortEmail)}))
     )
     (i32.const 1)
   )`);

emit(`  (func $digit (param $i i32) (result i32)
     (i32.sub (i32.load8_u (i32.add (i32.const ${VAL}) (local.get $i))) (i32.const 48))
   )`);

emit(`  (func $validDate (result i32)
     (local $i i32) (local $v i32)
     (local $y i32) (local $m i32) (local $d i32) (local $mp i32)
     (local $yy i64) (local $era i64) (local $yoe i64) (local $doy i64) (local $doe i64)
     (local $birth i64) (local $now i64)
     (if (i32.ne (global.get $lineLen) (i32.const 10))
       (then (return ${callFail(s.dateFmt, s.shortDate)}))
     )
     (block $fmtDone
       (loop $fmt
         (if (i32.ge_u (local.get $i) (i32.const 10))
           (then (br $fmtDone))
         )
         (if (i32.or (i32.eq (local.get $i) (i32.const 4)) (i32.eq (local.get $i) (i32.const 7)))
           (then
             (if (i32.ne (i32.load8_u (i32.add (i32.const ${VAL}) (local.get $i))) (i32.const 45))
               (then (return ${callFail(s.dateFmt, s.shortDate)}))
             )
           )
           (else
             (local.set $v (call $digit (local.get $i)))
             (if (i32.or (i32.lt_u (local.get $v) (i32.const 0)) (i32.gt_u (local.get $v) (i32.const 9)))
               (then (return ${callFail(s.dateFmt, s.shortDate)}))
             )
           )
         )
         (local.set $i (i32.add (local.get $i) (i32.const 1)))
         (br $fmt)
       )
     )
     (local.set $y (i32.add
       (i32.mul (call $digit (i32.const 0)) (i32.const 1000))
       (i32.add
         (i32.mul (call $digit (i32.const 1)) (i32.const 100))
         (i32.add (i32.mul (call $digit (i32.const 2)) (i32.const 10)) (call $digit (i32.const 3)))
       )
     ))
     (local.set $m (i32.add (i32.mul (call $digit (i32.const 5)) (i32.const 10)) (call $digit (i32.const 6))))
     (local.set $d (i32.add (i32.mul (call $digit (i32.const 8)) (i32.const 10)) (call $digit (i32.const 9))))
     (if (i32.or (i32.lt_s (local.get $m) (i32.const 1)) (i32.gt_s (local.get $m) (i32.const 12)))
       (then (return ${callFail(s.dateFmt, s.shortDate)}))
     )
     (if (i32.or (i32.lt_s (local.get $d) (i32.const 1)) (i32.gt_s (local.get $d) (i32.const 31)))
       (then (return ${callFail(s.dateFmt, s.shortDate)}))
     )
     (local.set $yy (i64.extend_i32_s (local.get $y)))
     (if (i32.le_s (local.get $m) (i32.const 2))
       (then (local.set $yy (i64.sub (local.get $yy) (i64.const 1))))
     )
     (local.set $era (i64.div_s (local.get $yy) (i64.const 400)))
     (local.set $yoe (i64.sub (local.get $yy) (i64.mul (local.get $era) (i64.const 400))))
     (local.set $mp (if (result i32) (i32.gt_s (local.get $m) (i32.const 2))
       (then (i32.sub (local.get $m) (i32.const 3)))
       (else (i32.add (local.get $m) (i32.const 9)))
     ))
     (local.set $doy (i64.add
       (i64.div_s
         (i64.add (i64.mul (i64.const 153) (i64.extend_i32_s (local.get $mp))) (i64.const 2))
         (i64.const 5)
       )
       (i64.sub (i64.extend_i32_s (local.get $d)) (i64.const 1))
     ))
     (local.set $doe (i64.add
       (i64.add
         (i64.mul (local.get $yoe) (i64.const 365))
         (i64.sub (i64.div_s (local.get $yoe) (i64.const 4)) (i64.div_s (local.get $yoe) (i64.const 100)))
       )
       (local.get $doy)
     ))
     (local.set $birth (i64.add
       (i64.sub (i64.mul (local.get $era) (i64.const 146097)) (i64.const 719468))
       (local.get $doe)
     ))
     (drop (call $clock_time_get (i32.const 0) (i64.const 0) (i32.const 48)))
     (local.set $now (i64.div_s (i64.load (i32.const 48)) (i64.const 86400000000000)))
     (if (i64.lt_u (local.get $now) (i64.add (local.get $birth) (i64.const 4748)))
       (then (return ${callFail(s.age13, s.shortAge13)}))
     )
     (global.set $needAgeJust (i64.ge_u (local.get $now) (i64.add (local.get $birth) (i64.const 6574))))
     (i32.const 1)
   )`);

const privateHosts = [
  s.localhost, s.loopback, s.lan192, s.lan10, s.linkLocal, s.unspecified,
];

emit(`  (func $publicHost (param $start i32) (result i32)
     (local $i i32) (local $b i32) (local $end i32) (local $dot i32)
     (local.set $i (local.get $start))
     (block $scanDone
       (loop $scan
         (if (i32.ge_u (local.get $i) (global.get $lineLen))
           (then
             (local.set $end (global.get $lineLen))
             (br $scanDone)
           )
         )
         (local.set $b (i32.load8_u (i32.add (i32.const ${VAL}) (local.get $i))))
         (if (i32.or (i32.eq (local.get $b) (i32.const 47)) (i32.eq (local.get $b) (i32.const 63)))
           (then
             (local.set $end (local.get $i))
             (br $scanDone)
           )
         )
         (if (i32.eq (local.get $b) (i32.const 64))
           (then (return (i32.const 0)))
         )
         (local.set $i (i32.add (local.get $i) (i32.const 1)))
         (br $scan)
       )
     )
     (local.set $i (local.get $start))
     (block $dotDone
       (loop $dots
         (if (i32.ge_u (local.get $i) (local.get $end))
           (then (br $dotDone))
         )
         (if (i32.eq (i32.load8_u (i32.add (i32.const ${VAL}) (local.get $i))) (i32.const 46))
           (then
             (local.set $dot (i32.const 1))
             (br $dotDone)
           )
         )
         (local.set $i (i32.add (local.get $i) (i32.const 1)))
         (br $dots)
       )
     )
     (if (i32.eqz (local.get $dot))
       (then (return (i32.const 0)))
     )
 ${privateHosts.map((h) => `    (if (call $startsWith (i32.add (i32.const ${VAL}) (local.get $start)) (i32.sub (local.get $end) (local.get $start)) (i32.const ${h.ptr}) (i32.const ${h.len})) (then (return (i32.const 0))))`).join("\n")}
     (i32.const 1)
   )`);

emit(`  (func $validUrl (result i32)
     (local $start i32)
     (if (call $isBlank)
       (then (return ${callFail(s.required, s.shortRequired)}))
     )
     (block $schemeDone
       (if (call $startsWith (i32.const ${VAL}) (global.get $lineLen) (i32.const ${s.https.ptr}) (i32.const ${s.https.len}))
         (then
           (local.set $start (i32.const 8))
           (br $schemeDone)
         )
       )
       (if (call $startsWith (i32.const ${VAL}) (global.get $lineLen) (i32.const ${s.http.ptr}) (i32.const ${s.http.len}))
         (then
           (local.set $start (i32.const 7))
           (br $schemeDone)
         )
       )
       (return ${callFail(s.urlScheme, s.shortUrlScheme)})
     )
     (if (i32.eqz (call $publicHost (local.get $start)))
       (then (return ${callFail(s.urlPublic, s.shortUrlPublic)}))
     )
     (i32.const 1)
   )`);

emit(`  (func $validScreenshot (result i32)
     (local $i i32) (local $dot i32) (local $extPtr i32) (local $extLen i32)
     (if (call $isBlank)
       (then (return ${callFail(s.required, s.shortRequired)}))
     )
     (if (i32.eqz (call $startsWith (i32.const ${VAL}) (global.get $lineLen) (i32.const ${s.https.ptr}) (i32.const ${s.https.len})))
       (then (return ${callFail(s.screenshotHttps, s.shortScreenshotHttps)}))
     )
     (if (i32.eqz (call $publicHost (i32.const 8)))
       (then (return ${callFail(s.screenshotPublic, s.shortScreenshotPublic)}))
     )
     (block $findDotDone
       (loop $findDot
         (if (i32.ge_u (local.get $i) (global.get $lineLen))
           (then (br $findDotDone))
         )
         (if (i32.eq (i32.load8_u (i32.add (i32.const ${VAL}) (local.get $i))) (i32.const 46))
           (then (local.set $dot (local.get $i)))
         )
         (local.set $i (i32.add (local.get $i) (i32.const 1)))
         (br $findDot)
       )
     )
     (if (i32.lt_s (local.get $dot) (i32.const 0))
       (then (return ${callFail(s.screenshotExt, s.shortScreenshotExt)}))
     )
     (local.set $extPtr (i32.add (i32.const ${VAL}) (i32.add (local.get $dot) (i32.const 1))))
     (local.set $extLen (i32.sub (global.get $lineLen) (i32.add (local.get $dot) (i32.const 1))))
 ${[s.extWebp, s.extPng, s.extJpg, s.extJpeg, s.extAvif, s.extHeic, s.extHeif]
   .map((ext) => `    (if (call $endsWithCI (local.get $extPtr) (local.get $extLen) (i32.const ${ext.ptr}) (i32.const ${ext.len})) (then (return (i32.const 1))))`)
   .join("\n")}
     (return ${callFail(s.screenshotExt, s.shortScreenshotExt)})
   )`);

emit(`  (func $validHours (result i32)
     (local $i i32) (local $b i32) (local $seenDot i32) (local $seenDigit i32)
     (local $whole i32) (local $frac i32) (local $scale i32) (local $total f64)
     (if (call $isBlank)
       (then (return ${callFail(s.required, s.shortRequired)}))
     )
     (block $lDone
       (loop $l
         (if (i32.ge_u (local.get $i) (global.get $lineLen))
           (then (br $lDone))
         )
         (local.set $b (i32.load8_u (i32.add (i32.const ${VAL}) (local.get $i))))
         (if (i32.eq (local.get $b) (i32.const 46))
           (then
             (if (local.get $seenDot)
               (then (return ${callFail(s.hours, s.shortHours)}))
             )
             (local.set $seenDot (i32.const 1))
           )
           (else
             (if (i32.or (i32.lt_u (local.get $b) (i32.const 48)) (i32.gt_u (local.get $b) (i32.const 57)))
               (then (return ${callFail(s.hours, s.shortHours)}))
             )
             (local.set $seenDigit (i32.const 1))
             (if (local.get $seenDot)
               (then
                 (local.set $frac (i32.add (i32.mul (local.get $frac) (i32.const 10)) (i32.sub (local.get $b) (i32.const 48))))
                 (local.set $scale (i32.mul (local.get $scale) (i32.const 10)))
               )
               (else
                 (local.set $whole (i32.add (i32.mul (local.get $whole) (i32.const 10)) (i32.sub (local.get $b) (i32.const 48))))
               )
             )
           )
         )
         (local.set $i (i32.add (local.get $i) (i32.const 1)))
         (br $l)
       )
     )
     (local.set $total (f64.add
       (f64.convert_i32_u (local.get $whole))
       (f64.div (f64.convert_i32_u (local.get $frac)) (f64.convert_i32_u (local.get $scale)))
     ))
     (if (i32.eqz (local.get $seenDigit))
       (then (return ${callFail(s.hours, s.shortHours)}))
     )
     (if (f64.le (local.get $total) (f64.const 0))
       (then (return ${callFail(s.hours, s.shortHours)}))
     )
     (i32.const 1)
   )`);

const validators = {
  nonblank: "$validNonBlank",
  optional: "$validOptional",
  ageJust: "$validAgeJust",
  email: "$validEmail",
  date: "$validDate",
  url: "$validUrl",
  screenshot: "$validScreenshot",
  hours: "$validHours",
};

emit(`  (func $validate (param $idx i32) (result i32)
 ${fields.map((field, i) => `    (if (i32.eq (local.get $idx) (i32.const ${i})) (then (return (call ${validators[field.valid]}))))`).join("\n")}
     (i32.const 0)
   )`);

emit(`  (func $labelInfo (param $idx i32)
 ${labels.map((label, i) => `    (if (i32.eq (local.get $idx) (i32.const ${i})) (then (global.set $labPtr (i32.const ${label.ptr})) (global.set $labLen (i32.const ${label.len})) (return)))`).join("\n")}
   )`);

emit(`  (func $shortLabelInfo (param $idx i32)
  ${shortLabels.map((label, i) => `    (if (i32.eq (local.get $idx) (i32.const ${i + IDENTITY})) (then (global.set $labPtr (i32.const ${label.ptr})) (global.set $labLen (i32.const ${label.len})) (return)))`).join("\n")}
    )`);

emit(`  (func $hintInfo (param $idx i32)
  ${hints.map((hint, i) => `    (if (i32.eq (local.get $idx) (i32.const ${i + IDENTITY})) (then (global.set $labPtr (i32.const ${hint.ptr})) (global.set $labLen (i32.const ${hint.len})) (return)))`).join("\n")}
    )`);

emit(`  (func $printLabel (param $idx i32)
     (call $labelInfo (local.get $idx))
     (call $puts (global.get $labPtr) (global.get $labLen))
   )`);

emit(`  (func $printAnswer (param $idx i32)
     (local $p i32) (local $n i32)
     (local.set $p (i32.add (i32.const ${ANSWERS}) (i32.mul (local.get $idx) (i32.const 256))))
     (local.set $n (i32.load (i32.add (i32.const ${LENS}) (i32.mul (local.get $idx) (i32.const 4)))))
     (call $putInt (i32.add (local.get $idx) (i32.const 1)))
     ${callStr(s.dotSpace)}
     (call $printLabel (local.get $idx))
     ${callStr(s.colonSpace)}
     (if (local.get $n)
       (then (call $puts (local.get $p) (local.get $n)))
       (else ${callStr(s.none)})
     )
     ${callStr(s.newline)}
   )`);

emit(`  (func $printDraft
     ${callStr(s.title)}
 ${fields.map((_, i) => `    (call $printAnswer (i32.const ${i}))`).join("\n")}
     ${callStr(s.checklist)}
   )`);

emit(`  (func $valuePtr (param $idx i32) (result i32)
      (if (i32.and (i32.eq (global.get $mode) (i32.const 1)) (i32.eq (local.get $idx) (global.get $sel)))
        (then (return (i32.const ${LINE})))
      )
      (i32.add (i32.const ${ANSWERS}) (i32.mul (local.get $idx) (i32.const 256)))
    )`);

emit(`  (func $valueLen (param $idx i32) (result i32)
      (if (i32.and (i32.eq (global.get $mode) (i32.const 1)) (i32.eq (local.get $idx) (global.get $sel)))
        (then (return (global.get $editLen)))
      )
      (i32.load (i32.add (i32.const ${LENS}) (i32.mul (local.get $idx) (i32.const 4))))
    )`);

emit(`  (func $fieldOk (param $idx i32) (result i32)
     (local $src i32) (local $len i32) (local $i i32)
     (if (i32.and (i32.eq (global.get $mode) (i32.const 1)) (i32.eq (local.get $idx) (global.get $sel)))
       (then
         (local.set $src (i32.const ${LINE}))
         (local.set $len (global.get $editLen))
       )
       (else
         (local.set $src (i32.add (i32.const ${ANSWERS}) (i32.mul (local.get $idx) (i32.const 256))))
         (local.set $len (i32.load (i32.add (i32.const ${LENS}) (i32.mul (local.get $idx) (i32.const 4)))))
       )
     )
     (if (i32.gt_u (local.get $len) (i32.const 255))
       (then (local.set $len (i32.const 255)))
     )
     (block $done
       (loop $l
         (if (i32.ge_u (local.get $i) (local.get $len))
           (then (br $done))
         )
         (i32.store8 (i32.add (i32.const ${VAL}) (local.get $i)) (i32.load8_u (i32.add (local.get $src) (local.get $i))))
         (local.set $i (i32.add (local.get $i) (i32.const 1)))
         (br $l)
       )
     )
     (global.set $lineLen (local.get $len))
     (call $validate (local.get $idx))
   )`);

emit(`  (func $countIdentity
      (local $i i32) (local $n i32)
      (global.set $idOk (i32.const 0))
      (block $done
        (loop $l
          (if (i32.ge_u (local.get $i) (i32.const ${IDENTITY})) (then (br $done)))
          (local.set $n (i32.load (i32.add (i32.const ${LENS}) (i32.mul (local.get $i) (i32.const 4)))))
          (if (local.get $n)
            (then (global.set $idOk (i32.add (global.get $idOk) (i32.const 1))))
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $l)
        )
      )
    )`);

emit(`  (func $countOk
      (local $i i32)
      (global.set $okCount (i32.const 0))
      (block $done
        (loop $l
          (if (i32.ge_u (local.get $i) (i32.const ${FORM_COUNT})) (then (br $done)))
          (if (call $fieldOk (i32.add (i32.const ${IDENTITY}) (local.get $i)))
            (then (global.set $okCount (i32.add (global.get $okCount) (i32.const 1))))
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $l)
        )
      )
    )`);

emit(`  (func $countGuide
      (local $i i32)
      (global.set $guideOk (i32.const 0))
  ${[6, 7, 5, 9].map((idx) => `    (if (call $fieldOk (i32.const ${idx})) (then (global.set $guideOk (i32.add (global.get $guideOk) (i32.const 1)))))`).join("\n")}
    )`);

emit(`  (func $printRow (param $idx i32) (param $row i32)
      (local $p i32) (local $n i32) (local $ok i32)
      (local $printed i32) (local $vmax i32)
      (local.set $p (call $valuePtr (local.get $idx)))
      (local.set $n (call $valueLen (local.get $idx)))
      (local.set $ok (call $fieldOk (local.get $idx)))
      (call $goto (local.get $row) (i32.add (global.get $leftW) (i32.const 1)))
      (if (i32.eq (local.get $idx) (global.get $sel))
        (then
          ${callStr(s.bgSel)}
          ${callStr(s.cyanB)}
          ${callStr(s.markerOn)}
        )
        (else ${callStr(s.markerOff)})
      )
      (call $putInt (i32.add (i32.sub (local.get $idx) (i32.const ${IDENTITY})) (i32.const 1)))
      ${callStr(s.dotSpace)}
      (call $shortLabelInfo (local.get $idx))
      ${callStr(s.cyanB)}
      (local.set $printed (call $printLimit (global.get $labPtr) (global.get $labLen) (i32.const 13)))
      ${callStr(s.fgReset)}
      ${callStr(s.spaceColon)}
      (local.set $vmax (i32.sub (i32.sub (global.get $midW) (i32.const 2)) (i32.add (local.get $printed) (i32.const 11))))
      (if (i32.lt_s (local.get $vmax) (i32.const 0)) (then (local.set $vmax (i32.const 0))))
      (drop (call $printLimit (local.get $p) (local.get $n) (local.get $vmax)))
      (if (i32.and (i32.eq (global.get $mode) (i32.const 1)) (i32.eq (local.get $idx) (global.get $sel)))
        (then ${callStr(s.yellowB)} ${callStr(s.underscore)})
      )
      ${callStr(s.fgReset)}
      ${callStr(s.bgReset)}
      (call $goto (local.get $row) (i32.sub (i32.add (global.get $leftW) (global.get $midW)) (i32.const 4)))
      (if (local.get $ok)
        (then ${callStr(s.greenB)} ${callStr(s.okChip)})
        (else ${callStr(s.redB)} ${callStr(s.badChip)})
      )
      ${callStr(s.fgReset)}
    )`);

emit(`  (func $vsep (param $row i32)
      (call $goto (local.get $row) (global.get $leftW))
      ${callStr(s.pipe)}
      (call $goto (local.get $row) (i32.add (global.get $leftW) (global.get $midW)))
      ${callStr(s.pipe)}
      (call $goto (local.get $row) (i32.sub (global.get $cols) (i32.const 1)))
      ${callStr(s.pipe)}
    )`);

emit(`  (func $printAnswerValue (param $idx i32) (param $max i32)
      (local $p i32) (local $n i32)
      (local.set $p (i32.add (i32.const ${ANSWERS}) (i32.mul (local.get $idx) (i32.const 256))))
      (local.set $n (i32.load (i32.add (i32.const ${LENS}) (i32.mul (local.get $idx) (i32.const 4)))))
      (drop (call $printLimit (local.get $p) (local.get $n) (local.get $max)))
    )`);

emit(`  (func $drawTop
      (local $w i32)
      (local.set $w (i32.sub (global.get $cols) (i32.const 1)))
      (call $boxTop (i32.const 1) (i32.const 1) (local.get $w))
      (call $goto (i32.const 2) (i32.const 1))
      ${callStr(s.band)}
      (call $spaces (local.get $w))
      (call $goto (i32.const 2) (i32.const 2))
      ${callStr(s.whiteB)} ${callStr(s.titleBand)}
      (call $goto (i32.const 2) (i32.const 11))
      ${callStr(s.dim)} ${callStr(s.subtitle)}
      (call $goto (i32.const 2) (i32.const 33))
      ${callStr(s.yellowB)}
      (call $printClock)
      ${callStr(s.fgReset)}
      (call $goto (i32.const 2) (i32.const 43))
      ${callStr(s.greenB)}
      (call $putInt (global.get $okCount))
      ${callStr(s.slash)}
      (call $putInt (i32.const ${FORM_COUNT}))
      ${callStr(s.okSuffix)}
      ${callStr(s.fgReset)}
      (call $goto (i32.const 2) (i32.const 51))
      ${callStr(s.cyan)} ${callStr(s.identityLab)}
      (call $gauge (global.get $idOk) (i32.const ${IDENTITY}) (i32.const 3) (i32.const 1))
      ${callStr(s.green)} ${callStr(s.fieldsLab)}
      (call $gauge (global.get $okCount) (i32.const ${FORM_COUNT}) (i32.const 3) (i32.const 2))
      ${callStr(s.magenta)} ${callStr(s.guideLab)}
      (call $gauge (global.get $guideOk) (i32.const 4) (i32.const 3) (i32.const 3))
      ${callStr(s.fgReset)}
      ${callStr(s.bgReset)}
    )`);

emit(`  (func $drawLeft
      (local $i i32) (local $gidx i32) (local $vmax i32)
      (call $goto (i32.const 4) (i32.const 2))
      ${callStr(s.magentaB)} ${callStr(s.metricsTitle)} ${callStr(s.fgReset)}
      (call $goto (i32.const 6) (i32.const 2))
      ${callStr(s.cyan)} ${callStr(s.identityLab)}
      (call $gauge (global.get $idOk) (i32.const ${IDENTITY}) (i32.const 8) (i32.const 1))
      ${callStr(s.dim)} ${callStr(s.slash)} (call $putInt (i32.const ${IDENTITY})) ${callStr(s.fgReset)}
      (call $goto (i32.const 7) (i32.const 2))
      ${callStr(s.green)} ${callStr(s.fieldsLab)}
      (call $gauge (global.get $okCount) (i32.const ${FORM_COUNT}) (i32.const 8) (i32.const 2))
      ${callStr(s.dim)} ${callStr(s.slash)} (call $putInt (i32.const ${FORM_COUNT})) ${callStr(s.fgReset)}
      (call $goto (i32.const 8) (i32.const 2))
      ${callStr(s.magenta)} ${callStr(s.guideLab)}
      (call $gauge (global.get $guideOk) (i32.const 4) (i32.const 8) (i32.const 3))
      ${callStr(s.dim)} ${callStr(s.slash)} (call $putInt (i32.const 4)) ${callStr(s.fgReset)}
      (call $goto (i32.const 10) (i32.const 2))
      ${callStr(s.magentaB)} ${callStr(s.hcaTitle)} ${callStr(s.fgReset)}
      (local.set $vmax (i32.sub (global.get $leftW) (i32.const 9)))
      (if (i32.lt_s (local.get $vmax) (i32.const 1)) (then (local.set $vmax (i32.const 1))))
      (local.set $i (i32.const 0))
      (block $hcaDone
        (loop $hca
          (if (i32.ge_u (local.get $i) (i32.const ${IDENTITY})) (then (br $hcaDone)))
          (call $goto (i32.add (i32.const 11) (local.get $i)) (i32.const 2))
          ${callStr(s.cyan)}
          (if (i32.eqz (local.get $i)) (then ${callStr(s.firstLab)}) (else (if (i32.eq (local.get $i) (i32.const 1)) (then ${callStr(s.lastLab)}) (else ${callStr(s.emailLab)}))))
          ${callStr(s.white)}
          (call $printAnswerValue (local.get $i) (local.get $vmax))
          ${callStr(s.fgReset)}
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $hca)
        )
      )
      (call $goto (i32.const 15) (i32.const 2))
      ${callStr(s.magentaB)} ${callStr(s.readyTitle)} ${callStr(s.fgReset)}
      (local.set $i (i32.const 0))
      (block $guideDone
        (loop $guide
          (if (i32.ge_u (local.get $i) (i32.const 4)) (then (br $guideDone)))
          ${[6, 7, 5, 9].map((idx, k) => `(if (i32.eq (local.get $i) (i32.const ${k})) (then (local.set $gidx (i32.const ${idx}))))`).join("\n          ")}
          (call $goto (i32.add (i32.const 16) (local.get $i)) (i32.const 2))
          (if (call $fieldOk (local.get $gidx))
            (then ${callStr(s.greenB)} ${callStr(s.checkOn)})
            (else ${callStr(s.dim)} ${callStr(s.checkOff)})
          )
          ${callStr(s.white)}
          ${s.guideItems.map((item, k) => `(if (i32.eq (local.get $i) (i32.const ${k})) (then ${callStr(item)}))`).join("\n          ")}
          ${callStr(s.fgReset)}
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $guide)
        )
      )
    )`);

emit(`  (func $drawMiddle
      (local $i i32) (local $r i32)
      (call $goto (i32.const 4) (i32.add (global.get $leftW) (i32.const 2)))
      ${callStr(s.dim)} ${callStr(s.fieldsTitle)}
      (call $putInt (global.get $okCount))
      ${callStr(s.slash)}
      (call $putInt (i32.const ${FORM_COUNT}))
      ${callStr(s.okSuffix)}
      ${callStr(s.requiredNote)}
      ${callStr(s.fgReset)}
      (local.set $i (i32.const 0))
      (block $done
        (loop $l
          (if (i32.ge_u (local.get $i) (global.get $view)) (then (br $done)))
          (local.set $r (i32.add (i32.const 5) (local.get $i)))
          (call $printRow (i32.add (global.get $top) (local.get $i)) (local.get $r))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $l)
        )
      )
      (call $drawIssues)
    )`);

emit(`  (func $drawIssues
      (local $i i32) (local $idx i32) (local $shown i32) (local $max i32)
      (call $goto (i32.const 14) (i32.add (global.get $leftW) (i32.const 2)))
      ${callStr(s.magentaB)} ${callStr(s.issuesTitle)} ${callStr(s.fgReset)}
      (local.set $max (i32.sub (global.get $rows) (i32.const 17)))
      (if (i32.lt_s (local.get $max) (i32.const 0)) (then (local.set $max (i32.const 0))))
      (if (i32.gt_s (local.get $max) (i32.const ${FORM_COUNT})) (then (local.set $max (i32.const ${FORM_COUNT}))))
      (local.set $i (i32.const 0))
      (block $issuesDone
        (loop $issues
          (if (i32.ge_u (local.get $i) (i32.const ${FORM_COUNT})) (then (br $issuesDone)))
          (if (i32.ge_u (local.get $shown) (local.get $max)) (then (br $issuesDone)))
          (local.set $idx (i32.add (i32.const ${IDENTITY}) (local.get $i)))
          (if (i32.eqz (call $fieldOk (local.get $idx)))
            (then
              (call $goto (i32.add (i32.const 15) (local.get $shown)) (i32.add (global.get $leftW) (i32.const 2)))
              ${callStr(s.redB)} ${callStr(s.bangSpace)} ${callStr(s.fgReset)}
              (call $putInt (i32.add (local.get $i) (i32.const 1)))
              ${callStr(s.dotSpace)}
              (call $shortLabelInfo (local.get $idx))
              ${callStr(s.cyanB)}
              (drop (call $printLimit (global.get $labPtr) (global.get $labLen) (i32.const 12)))
              ${callStr(s.fgReset)}
              ${callStr(s.colonSpace)}
              ${callStr(s.dim)}
              (drop (call $printLimit (global.get $shortPtr) (global.get $shortLen) (i32.sub (global.get $midW) (i32.const 22))))
              ${callStr(s.fgReset)}
              (local.set $shown (i32.add (local.get $shown) (i32.const 1)))
            )
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $issues)
        )
      )
      (if (i32.eqz (local.get $shown))
        (then
          (call $goto (i32.const 15) (i32.add (global.get $leftW) (i32.const 2)))
          ${callStr(s.greenB)} ${callStr(s.valid)} ${callStr(s.fgReset)}
        )
      )
    )`);

emit(`  (func $drawRight
      (local $rs i32) (local $w i32) (local $interior i32)
      (local $p i32) (local $n i32) (local $k i32)
      (local.set $rs (i32.add (i32.add (global.get $leftW) (global.get $midW)) (i32.const 1)))
      (local.set $w (i32.sub (global.get $cols) (i32.const 1)))
      (local.set $interior (i32.sub (i32.sub (local.get $w) (local.get $rs)) (i32.const 1)))
      (if (i32.lt_s (local.get $interior) (i32.const 1)) (then (local.set $interior (i32.const 1))))
      (call $goto (i32.const 4) (i32.add (local.get $rs) (i32.const 1)))
      ${callStr(s.magentaB)} ${callStr(s.detailTitle)} ${callStr(s.fgReset)}
      (call $goto (i32.const 5) (i32.add (local.get $rs) (i32.const 1)))
      ${callStr(s.cyanB)}
      (call $shortLabelInfo (global.get $sel))
      (drop (call $printLimit (global.get $labPtr) (global.get $labLen) (local.get $interior)))
      ${callStr(s.fgReset)}
      (local.set $p (call $valuePtr (global.get $sel)))
      (local.set $n (call $valueLen (global.get $sel)))
      (local.set $k (i32.const 0))
      (block $partsDone
        (loop $parts
          (if (i32.ge_u (local.get $k) (i32.const 3)) (then (br $partsDone)))
          (call $goto (i32.add (i32.const 6) (local.get $k)) (i32.add (local.get $rs) (i32.const 1)))
          ${callStr(s.white)}
          (drop (call $printSlice (local.get $p) (local.get $n) (i32.mul (local.get $k) (local.get $interior)) (local.get $interior)))
          ${callStr(s.fgReset)}
          (local.set $k (i32.add (local.get $k) (i32.const 1)))
          (br $parts)
        )
      )
      (call $goto (i32.const 10) (i32.add (local.get $rs) (i32.const 1)))
      ${callStr(s.magentaB)} ${callStr(s.statusTitle)} ${callStr(s.fgReset)}
      (if (call $fieldOk (global.get $sel))
        (then
          (call $goto (i32.const 11) (i32.add (local.get $rs) (i32.const 1)))
          ${callStr(s.greenB)} ${callStr(s.valid)} ${callStr(s.fgReset)}
        )
        (else
          ${callStr(s.redB)}
          (local.set $k (i32.const 0))
          (block $errDone
            (loop $errLines
              (if (i32.ge_u (local.get $k) (i32.const 2)) (then (br $errDone)))
              (call $goto (i32.add (i32.const 11) (local.get $k)) (i32.add (local.get $rs) (i32.const 1)))
              (drop (call $printSlice (global.get $errPtr) (global.get $errLen) (i32.mul (local.get $k) (local.get $interior)) (local.get $interior)))
              (local.set $k (i32.add (local.get $k) (i32.const 1)))
              (br $errLines)
            )
          )
          ${callStr(s.fgReset)}
        )
      )
      (call $goto (i32.const 13) (i32.add (local.get $rs) (i32.const 1)))
      ${callStr(s.dim)} ${callStr(s.hintLab)}
      (call $hintInfo (global.get $sel))
      (drop (call $printLimit (global.get $labPtr) (global.get $labLen) (local.get $interior)))
      ${callStr(s.fgReset)}
    )`);

emit(`  (func $drawBottom
      (local $w i32) (local $row i32)
      (local.set $w (i32.sub (global.get $cols) (i32.const 1)))
      (local.set $row (i32.sub (global.get $rows) (i32.const 1)))
      (call $goto (local.get $row) (i32.const 2))
      ${callStr(s.legend)}
      (call $goto (local.get $row) (i32.sub (local.get $w) (i32.const 18)))
      ${callStr(s.dim)} ${callStr(s.note)} ${callStr(s.fgReset)} ${callStr(s.bgReset)}
    )`);

emit(`  (func $drawList
      (local $w i32) (local $rs i32) (local $rw i32) (local $i i32) (local $rb i32)
      (global.set $tick (i32.add (global.get $tick) (i32.const 1)))
      (call $paintBackground)
      (call $countIdentity)
      (call $countOk)
      (call $countGuide)
      (local.set $w (i32.sub (global.get $cols) (i32.const 1)))
      (local.set $rs (i32.add (i32.add (global.get $leftW) (global.get $midW)) (i32.const 1)))
      (local.set $rw (i32.sub (i32.sub (local.get $w) (global.get $leftW)) (global.get $midW)))
      (call $drawTop)
      (call $boxTop (i32.const 3) (i32.const 1) (global.get $leftW))
      (call $boxTop (i32.const 3) (i32.add (global.get $leftW) (i32.const 1)) (global.get $midW))
      (call $boxTop (i32.const 3) (local.get $rs) (local.get $rw))
      (call $drawLeft)
      (call $drawMiddle)
      (call $drawRight)
      (local.set $rb (i32.sub (global.get $rows) (i32.const 3)))
      (local.set $i (i32.const 4))
      (block $sepsDone
        (loop $seps
          (if (i32.gt_s (local.get $i) (local.get $rb)) (then (br $sepsDone)))
          (call $vsep (local.get $i))
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $seps)
        )
      )
      (call $boxTop (i32.sub (global.get $rows) (i32.const 2)) (i32.const 1) (global.get $leftW))
      (call $boxTop (i32.sub (global.get $rows) (i32.const 2)) (i32.add (global.get $leftW) (i32.const 1)) (global.get $midW))
      (call $boxTop (i32.sub (global.get $rows) (i32.const 2)) (local.get $rs) (local.get $rw))
      (call $drawBottom)
      (call $boxTop (global.get $rows) (i32.const 1) (local.get $w))
    )`);
emit(`  (func $printDraftRow (param $idx i32) (param $row i32)
      (local $p i32) (local $n i32) (local $w i32) (local $lab i32) (local $max i32)
      (local.set $w (i32.sub (global.get $cols) (i32.const 1)))
      (local.set $p (call $valuePtr (local.get $idx)))
      (local.set $n (call $valueLen (local.get $idx)))
      (call $goto (local.get $row) (i32.const 2))
      (call $putInt (i32.add (local.get $idx) (i32.const 1)))
      ${callStr(s.dotSpace)}
      (call $labelInfo (local.get $idx))
      ${callStr(s.cyan)}
      (local.set $lab (call $printLimit (global.get $labPtr) (global.get $labLen) (i32.const 44)))
      ${callStr(s.fgReset)}
      ${callStr(s.spaceColon)}
      (local.set $max (i32.sub (local.get $w) (i32.add (local.get $lab) (i32.const 12))))
      (if (i32.lt_s (local.get $max) (i32.const 0)) (then (local.set $max (i32.const 0))))
      (drop (call $printLimit (local.get $p) (local.get $n) (local.get $max)))
    )`);

emit(`  (func $drawDraft
      (local $w i32) (local $i i32) (local $r i32) (local $gidx i32)
      (local.set $w (i32.sub (global.get $cols) (i32.const 1)))
      (call $paintBackground)
      (call $countIdentity)
      (call $countOk)
      (call $countGuide)
      (call $boxTop (i32.const 1) (i32.const 1) (local.get $w))
      (call $goto (i32.const 2) (i32.const 2))
      ${callStr(s.magentaB)} ${callStr(s.draftHeader)} ${callStr(s.fgReset)}
      (call $goto (i32.const 2) (i32.sub (local.get $w) (i32.const 20)))
      ${callStr(s.dim)} ${callStr(s.subtitle)} ${callStr(s.fgReset)}
      (call $boxTop (i32.const 3) (i32.const 1) (local.get $w))
      (local.set $i (i32.const 0))
      (block $rowsDone
        (loop $rows
          (if (i32.ge_u (local.get $i) (i32.const ${FIELD_COUNT})) (then (br $rowsDone)))
          (local.set $r (i32.add (i32.const 4) (local.get $i)))
          (call $printDraftRow (local.get $i) (local.get $r))
          (call $goto (local.get $r) (local.get $w))
          ${callStr(s.pipe)}
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $rows)
        )
      )
      (call $goto (i32.const 16) (i32.const 2))
      ${callStr(s.cyanB)} ${callStr(s.progressLab)}
      (call $putInt (global.get $okCount))
      ${callStr(s.slash)}
      (call $putInt (i32.const ${FIELD_COUNT}))
      ${callStr(s.fgReset)}
      (call $gauge (global.get $okCount) (i32.const ${FIELD_COUNT}) (i32.const 16) (i32.const 2))
      (call $goto (i32.const 16) (local.get $w))
      ${callStr(s.pipe)}
      (local.set $i (i32.const 0))
      (block $guideDone
        (loop $guide
          (if (i32.ge_u (local.get $i) (i32.const 4)) (then (br $guideDone)))
          ${[6, 7, 5, 9].map((idx, k) => `(if (i32.eq (local.get $i) (i32.const ${k})) (then (local.set $gidx (i32.const ${idx}))))`).join("\n          ")}
          (local.set $r (i32.add (i32.const 18) (local.get $i)))
          (call $goto (local.get $r) (i32.const 2))
          (if (call $fieldOk (local.get $gidx))
            (then ${callStr(s.greenB)} ${callStr(s.checkOn)})
            (else ${callStr(s.dim)} ${callStr(s.checkOff)})
          )
          ${callStr(s.white)}
          ${s.guideItems.map((item, k) => `(if (i32.eq (local.get $i) (i32.const ${k})) (then ${callStr(item)}))`).join("\n          ")}
          ${callStr(s.fgReset)}
          (call $goto (local.get $r) (local.get $w))
          ${callStr(s.pipe)}
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
          (br $guide)
        )
      )
      (call $goto (i32.sub (global.get $rows) (i32.const 1)) (i32.const 2))
      ${callStr(s.draftLegend)}
      (call $goto (i32.sub (global.get $rows) (i32.const 1)) (i32.sub (local.get $w) (i32.const 18)))
      ${callStr(s.dim)} ${callStr(s.note)} ${callStr(s.fgReset)} ${callStr(s.bgReset)}
      (call $boxTop (global.get $rows) (i32.const 1) (local.get $w))
    )`);

emit(`  (func $adjustTop
     (local $v i32)
     (local.set $v (global.get $view))
     (if (i32.lt_s (local.get $v) (i32.const 1))
       (then (local.set $v (i32.const 1)))
     )
     (if (i32.gt_s (global.get $top) (i32.sub (i32.const ${FIELD_COUNT}) (local.get $v)))
       (then (global.set $top (i32.sub (i32.const ${FIELD_COUNT}) (local.get $v))))
     )
     (if (i32.lt_s (global.get $top) (i32.const ${IDENTITY}))
       (then (global.set $top (i32.const ${IDENTITY})))
     )
     (if (i32.lt_s (global.get $sel) (global.get $top))
       (then (global.set $top (global.get $sel)))
     )
     (if (i32.ge_u (global.get $sel) (i32.add (global.get $top) (local.get $v)))
       (then (global.set $top (i32.add (i32.sub (global.get $sel) (local.get $v)) (i32.const 1))))
     )
   )`);

emit(`  (func $updateView
      (local $w i32) (local $v i32)
      (local.set $w (i32.sub (global.get $cols) (i32.const 1)))
      (if (i32.lt_s (local.get $w) (i32.const 70))
        (then
          (global.set $leftW (i32.const 22))
          (global.set $midW (i32.const 34))
          (global.set $rightW (i32.sub (local.get $w) (i32.const 56)))
          (if (i32.lt_s (global.get $rightW) (i32.const 1)) (then (global.set $rightW (i32.const 1))))
        )
        (else
          (global.set $leftW (i32.div_u (i32.mul (local.get $w) (i32.const 26)) (i32.const 100)))
          (global.set $midW (i32.div_u (i32.mul (local.get $w) (i32.const 44)) (i32.const 100)))
          (if (i32.lt_s (global.get $leftW) (i32.const 24)) (then (global.set $leftW (i32.const 24))))
          (if (i32.lt_s (global.get $midW) (i32.const 38)) (then (global.set $midW (i32.const 38))))
          (if (i32.gt_u (i32.add (global.get $leftW) (global.get $midW)) (i32.sub (local.get $w) (i32.const 24)))
            (then (global.set $midW (i32.sub (i32.sub (local.get $w) (i32.const 24)) (global.get $leftW))))
          )
          (if (i32.lt_s (global.get $midW) (i32.const 24)) (then (global.set $midW (i32.const 24))))
          (global.set $rightW (i32.sub (i32.sub (local.get $w) (global.get $leftW)) (global.get $midW)))
        )
      )
      (local.set $v (i32.sub (global.get $rows) (i32.const 7)))
      (if (i32.lt_s (local.get $v) (i32.const 1)) (then (local.set $v (i32.const 1))))
      (if (i32.gt_s (local.get $v) (i32.const ${FORM_COUNT})) (then (local.set $v (i32.const ${FORM_COUNT}))))
      (global.set $view (local.get $v))
      (call $adjustTop)
    )`);

emit(`  (func $enterEdit
     (local $i i32) (local $n i32)
     (local.set $n (i32.load (i32.add (i32.const ${LENS}) (i32.mul (global.get $sel) (i32.const 4)))))
     (if (i32.gt_u (local.get $n) (i32.const 255))
       (then (local.set $n (i32.const 255)))
     )
     (block $done
       (loop $l
         (if (i32.ge_u (local.get $i) (local.get $n))
           (then (br $done))
         )
         (i32.store8 (i32.add (i32.const ${LINE}) (local.get $i))
           (i32.load8_u (i32.add (i32.add (i32.const ${ANSWERS}) (i32.mul (global.get $sel) (i32.const 256))) (local.get $i))))
         (local.set $i (i32.add (local.get $i) (i32.const 1)))
         (br $l)
       )
     )
     (global.set $editLen (local.get $n))
     (global.set $mode (i32.const 1))
     (global.set $dirty (i32.const 1))
   )`);

emit(`  (func $commitEdit
     (call $setAnswer (global.get $sel) (i32.const ${LINE}) (global.get $editLen))
     (global.set $mode (i32.const 0))
     (global.set $dirty (i32.const 1))
   )`);

emit(`  (func $cancelEdit
     (global.set $mode (i32.const 0))
     (global.set $dirty (i32.const 1))
   )`);

emit(`  (func $toggleDraft
     (if (i32.eq (global.get $mode) (i32.const 2))
       (then (global.set $mode (i32.const 0)))
       (else (global.set $mode (i32.const 2)))
     )
     (global.set $dirty (i32.const 1))
   )`);

emit(`  (func $moveUp
     (if (i32.gt_s (global.get $sel) (i32.const ${IDENTITY}))
       (then
         (global.set $sel (i32.sub (global.get $sel) (i32.const 1)))
         (global.set $dirty (i32.const 1))
         (call $adjustTop)
       )
     )
   )`);

emit(`  (func $moveDown
     (if (i32.lt_u (global.get $sel) (i32.const ${FIELD_COUNT - 1}))
       (then
         (global.set $sel (i32.add (global.get $sel) (i32.const 1)))
         (global.set $dirty (i32.const 1))
         (call $adjustTop)
       )
     )
   )`);

emit(`  (func $quit
     (global.set $quitting (i32.const 1))
     ${callStr(s.altOff)}
     ${callStr(s.showCursor)}
     ${callStr(s.reset)}
     (call $printDraft)
     (call $proc_exit (i32.const 0))
   )`);

emit(`  (func $handleKey (param $b i32)
     (if (i32.eq (local.get $b) (i32.const 3))
       (then (call $quit) (return))
     )
     (if (i32.or (i32.eq (local.get $b) (i32.const 13)) (i32.eq (local.get $b) (i32.const 10)))
       (then
         (if (i32.eq (global.get $mode) (i32.const 1))
           (then (call $commitEdit))
           (else
             (if (i32.ne (global.get $mode) (i32.const 2))
               (then (call $enterEdit))
             )
           )
         )
         (return)
       )
     )
     (if (i32.or (i32.eq (local.get $b) (i32.const 8)) (i32.eq (local.get $b) (i32.const 127)))
       (then
         (if (i32.and (i32.eq (global.get $mode) (i32.const 1)) (i32.gt_u (global.get $editLen) (i32.const 0)))
           (then
             (global.set $editLen (i32.sub (global.get $editLen) (i32.const 1)))
             (global.set $dirty (i32.const 1))
           )
         )
         (return)
       )
     )
     (if (i32.and (i32.ge_u (local.get $b) (i32.const 32)) (i32.le_u (local.get $b) (i32.const 126)))
       (then
         (if (i32.eq (global.get $mode) (i32.const 1))
           (then
             (if (i32.lt_u (global.get $editLen) (i32.const 255))
               (then
                 (i32.store8 (i32.add (i32.const ${LINE}) (global.get $editLen)) (local.get $b))
                 (global.set $editLen (i32.add (global.get $editLen) (i32.const 1)))
                 (global.set $dirty (i32.const 1))
               )
             )
           )
           (else
             (if (i32.eq (local.get $b) (i32.const 100))
               (then (call $toggleDraft))
             )
             (if (i32.eq (local.get $b) (i32.const 113))
               (then (call $quit) (return))
             )
           )
         )
       )
     )
   )`);

emit(`  (func $processByte (param $b i32)
     (if (i32.eq (global.get $escState) (i32.const 2))
       (then
         (if (i32.and (i32.eq (local.get $b) (i32.const 65)) (i32.ne (global.get $mode) (i32.const 1)))
           (then (call $moveUp))
         )
         (if (i32.and (i32.eq (local.get $b) (i32.const 66)) (i32.ne (global.get $mode) (i32.const 1)))
           (then (call $moveDown))
         )
         (global.set $escState (i32.const 0))
         (return)
       )
     )
     (if (i32.eq (global.get $escState) (i32.const 1))
       (then
         (global.set $escState (i32.const 0))
         (if (i32.eq (local.get $b) (i32.const 91))
           (then (global.set $escState (i32.const 2)) (return))
         )
         (if (i32.eq (local.get $b) (i32.const 27))
           (then (global.set $escState (i32.const 1)) (return))
         )
         (if (i32.eq (global.get $mode) (i32.const 1))
           (then (call $cancelEdit))
           (else
             (if (i32.eq (global.get $mode) (i32.const 2))
               (then
                 (global.set $mode (i32.const 0))
                 (global.set $dirty (i32.const 1))
               )
             )
           )
         )
         (call $handleKey (local.get $b))
         (return)
       )
     )
     (if (i32.eq (local.get $b) (i32.const 27))
       (then (global.set $escState (i32.const 1)) (return))
     )
     (call $handleKey (local.get $b))
   )`);

emit(`  (func $prefill
     (local $p i32) (local $count i32) (local $len i32)
     (local $fp i32) (local $fl i32) (local $lp i32) (local $ll i32)
     (local $ep i32) (local $el i32) (local $dp i32) (local $dl i32)
     (local $i i32) (local $sp i32) (local $sl i32)
     (call $profile (i32.const ${PROFILE}))
     (local.set $p (i32.const ${PROFILE}))
     (local.set $count (i32.load (local.get $p)))
     (if (i32.ne (local.get $count) (i32.const 5))
       (then (return))
     )
     (local.set $p (i32.add (local.get $p) (i32.const 4)))
     (local.set $len (i32.load (local.get $p)))
     (local.set $p (i32.add (local.get $p) (i32.const 4)))
     (if (i32.gt_u (local.get $len) (i32.const 255))
       (then (local.set $len (i32.const 255)))
     )
     (local.set $fp (local.get $p))
     (local.set $fl (local.get $len))
     (local.set $p (i32.add (local.get $p) (local.get $len)))
     (local.set $len (i32.load (local.get $p)))
     (local.set $p (i32.add (local.get $p) (i32.const 4)))
     (if (i32.gt_u (local.get $len) (i32.const 255))
       (then (local.set $len (i32.const 255)))
     )
     (local.set $lp (local.get $p))
     (local.set $ll (local.get $len))
     (local.set $p (i32.add (local.get $p) (local.get $len)))
     (local.set $len (i32.load (local.get $p)))
     (local.set $p (i32.add (local.get $p) (i32.const 4)))
     (if (i32.gt_u (local.get $len) (i32.const 255))
       (then (local.set $len (i32.const 255)))
     )
     (local.set $ep (local.get $p))
     (local.set $el (local.get $len))
     (local.set $p (i32.add (local.get $p) (local.get $len)))
     (local.set $len (i32.load (local.get $p)))
     (local.set $p (i32.add (local.get $p) (i32.const 4)))
     (if (i32.gt_u (local.get $len) (i32.const 255))
       (then (local.set $len (i32.const 255)))
     )
     (local.set $dp (local.get $p))
     (local.set $dl (local.get $len))
     (local.set $p (i32.add (local.get $p) (local.get $len)))
     (local.set $len (i32.load (local.get $p)))
     (if (i32.gt_u (local.get $len) (i32.const 255))
       (then (local.set $len (i32.const 255)))
     )
     (if (local.get $fl)
       (then (call $setAnswer (i32.const 0) (local.get $fp) (local.get $fl)))
     )
     (if (local.get $ll)
       (then (call $setAnswer (i32.const 1) (local.get $lp) (local.get $ll)))
     )
     (if (local.get $el)
       (then (call $setAnswer (i32.const 2) (local.get $ep) (local.get $el)))
     )
     (if (i32.and (i32.eqz (local.get $fl)) (i32.and (i32.eqz (local.get $ll)) (i32.gt_u (local.get $dl) (i32.const 0))))
       (then
         (local.set $i (i32.const 0))
         (local.set $sp (i32.const -1))
         (block $findDone
           (loop $find
             (if (i32.ge_u (local.get $i) (local.get $dl))
               (then (br $findDone))
             )
             (if (i32.eq (i32.load8_u (i32.add (local.get $dp) (local.get $i))) (i32.const 32))
               (then
                 (local.set $sp (local.get $i))
                 (br $findDone)
               )
             )
             (local.set $i (i32.add (local.get $i) (i32.const 1)))
             (br $find)
           )
         )
         (if (i32.lt_s (local.get $sp) (i32.const 0))
           (then (call $setAnswer (i32.const 0) (local.get $dp) (local.get $dl)))
           (else
             (call $setAnswer (i32.const 0) (local.get $dp) (local.get $sp))
             (local.set $sl (i32.sub (local.get $dl) (i32.add (local.get $sp) (i32.const 1))))
             (if (local.get $sl)
               (then (call $setAnswer (i32.const 1) (i32.add (local.get $dp) (i32.add (local.get $sp) (i32.const 1))) (local.get $sl)))
             )
           )
         )
       )
     )
   )`);

emit(`  (func $step (export "step")
     (local $n i32) (local $i i32) (local $b i32) (local $c i32) (local $r i32)
     (if (i32.eqz (global.get $started))
       (then
         (global.set $started (i32.const 1))
         (global.set $needAgeJust (i32.const 0))
         (global.set $mode (i32.const 0))
         (global.set $sel (i32.const ${IDENTITY}))
         (global.set $top (i32.const ${IDENTITY}))
         (global.set $escState (i32.const 0))
         (global.set $dirty (i32.const 1))
         (global.set $quitting (i32.const 0))
         (call $prefill)
         (call $tui_size (i32.const ${SIZE}))
         (global.set $cols (i32.load (i32.const ${SIZE})))
         (global.set $rows (i32.load (i32.add (i32.const ${SIZE}) (i32.const 4))))
         (call $updateView)
         ${callStr(s.altOn)}
         ${callStr(s.hideCursor)}
       )
       (else
         (call $tui_size (i32.const ${SIZE}))
         (local.set $c (i32.load (i32.const ${SIZE})))
         (local.set $r (i32.load (i32.add (i32.const ${SIZE}) (i32.const 4))))
         (if (i32.or (i32.ne (local.get $c) (global.get $cols)) (i32.ne (local.get $r) (global.get $rows)))
           (then
             (global.set $cols (local.get $c))
             (global.set $rows (local.get $r))
             (call $updateView)
             (global.set $dirty (i32.const 1))
           )
         )
       )
     )
     (i32.store (i32.const 16) (i32.const 2304))
     (i32.store (i32.const 20) (i32.const 250))
     (i32.store (i32.const 24) (i32.const 0))
     (drop (call $fd_read (i32.const 0) (i32.const 16) (i32.const 1) (i32.const 24)))
     (local.set $n (i32.load (i32.const 24)))
     (if (i32.gt_u (local.get $n) (i32.const 250))
       (then (local.set $n (i32.const 250)))
     )
     (local.set $i (i32.const 0))
     (block $done
       (loop $l
         (if (i32.ge_u (local.get $i) (local.get $n))
           (then (br $done))
         )
         (local.set $b (i32.load8_u (i32.add (i32.const 2304) (local.get $i))))
         (call $processByte (local.get $b))
         (if (global.get $quitting)
           (then (br $done))
         )
         (local.set $i (i32.add (local.get $i) (i32.const 1)))
         (br $l)
       )
     )
     (if (global.get $quitting)
       (then (return))
     )
     (if (global.get $dirty)
       (then
         (if (i32.eq (global.get $mode) (i32.const 2))
           (then (call $drawDraft))
           (else (call $drawList))
         )
         (global.set $dirty (i32.const 0))
       )
     )
   )`);

emit(...data);
emit(")");

writeFileSync(output, lines.join("\n") + "\n");
console.log(`generated ${output}`);
