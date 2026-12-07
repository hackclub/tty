import { BASE_CSS, escapeHtml, headTags, siteFooter, tabBar } from "./site-layout.mjs";

const LEGAL_CSS = `.doc{flex:1;width:100%;max-width:760px;margin:0 auto;padding:clamp(36px,7vh,72px) clamp(8px,3vw,32px) 40px;min-width:0}
.doc h1{font-size:clamp(34px,5.2vw,52px);font-weight:600;line-height:1.02;letter-spacing:-.04em}
.doc .lede{margin-top:14px;color:var(--soft);text-wrap:pretty}
.doc h2{font-size:20px;font-weight:600;letter-spacing:-.02em;margin:44px 0 12px}
.doc p,.doc li{color:var(--soft);text-wrap:pretty}
.doc p+p,.doc ul+p,.doc p+ul{margin-top:12px}
.doc ul{padding-left:20px;display:grid;gap:8px}
.doc strong{color:var(--text);font-weight:600}
.doc a{color:var(--text);text-underline-offset:3px}
.doc .updated{margin-top:44px;font-size:13px;color:var(--mute)}`;

function legalPage({ path, title, description, iconVersion, script, body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
${headTags({ title: `${title} - tty`, description, iconVersion })}
<meta property="og:title" content="${escapeHtml(title)} - tty">
<meta property="og:description" content="${escapeHtml(description)}">
<style>${BASE_CSS}
${LEGAL_CSS}</style>
</head>
<body>
<div class="page">
<main class="intro">
${tabBar(path)}
<article class="doc">
${body}
</article>
${siteFooter()}
</main>
</div>
<script type="module" src="${script}"></script>
</body>
</html>
`;
}

const RULES = `<h1>Rules</h1>
<p class="lede">tty is a Hack Club YSWS (You Ship, We Ship). Build a terminal app, ship it, and get prizes for the hours a reviewer approves. These are the rules, kept short.</p>

<h2>Who can take part</h2>
<p>Teens 18 and under, as in the YSWS guidelines. You need a Hack Club account with a linked Slack ID, and a verified identity on Hack Club Auth to ship. Reviewers check your age against the birthday on your account.</p>

<h2>What to build</h2>
<p>A terminal app: a TUI or a CLI that you wrote. It has to be your own work. Not allowed: school assignments, tutorial copies, paid Hack Club work, hours also counted for another event, and block coding.</p>

<h2>What counts as shipped</h2>
<ul>
<li><strong>Code:</strong> the full source in a public repo with real commit history and a README that explains how to install and run it.</li>
<li><strong>Demo:</strong> something anyone can run without building it: a package (npm, PyPI, crates.io, Homebrew) or a release binary. A repo that only has source does not count.</li>
<li><strong>Screenshot:</strong> an https link to a still image of the app running. No GIFs or video.</li>
<li><strong>Description:</strong> what it does, accurately.</li>
</ul>

<h2>Hackatime</h2>
<p>Time is tracked with Hackatime. Connect your account on the projects page and pick the Hackatime projects that belong to the app. They have to be yours and match the repo. Time before the program start date does not count, and scripted or faked heartbeats are fraud.</p>

<h2>AI use</h2>
<p>Using AI is allowed, but you have to say so when you add the project, and how you used it. Time spent with AI coding counts at one third at most, and one-prompt output is not your work. Time on art and assets counts at 30% of the approved hours at most.</p>

<h2>Review</h2>
<p>Shipping sends the project to a reviewer, and it is locked while it is in review.</p>
<ul>
<li><strong>T1</strong> checks that the project works, that the repo, demo and screenshot are in order, that you are eligible and that it is not a duplicate.</li>
<li><strong>T2</strong>, a different reviewer, checks your Hackatime time against the work and sets the approved hours. Approved hours can be lower than what you tracked, and you get a reason when they are.</li>
</ul>
<p>A reviewer can approve it, ask for changes (you fix it and ship again) or reject it. A rejected project cannot be shipped again. The reviewer's note shows on your projects page and in <code>hc projects</code>.</p>

<h2>Updates to approved projects</h2>
<p>An approved project is locked. New work on it is reviewed as an update, and only the new hours count. Hours that were already approved are never counted twice.</p>

<h2>Shells and the shop</h2>
<p>Every approved hour earns 1 shell. A shell is worth a set amount of prize value, shown in the shop, and sometimes a promo raises it for a while. Orders take shells right away and stay pending until Hack Club sends them out. You can cancel a pending order to get the shells back. Prizes are not exchangeable for cash. If a reviewer later reverts an approval, those shells are taken back.</p>

<h2>Referrals</h2>
<p>Share your referral link. Someone who signs in to tty for the first time through it is a <strong>passive</strong> referral, and becomes <strong>active</strong> once they have 2 hours of approved projects. Referring yourself or an account you control does not count.</p>

<h2>Fraud and bans</h2>
<p>Fake Hackatime data, plagiarism, manufactured commit history, duplicate accounts and anything else meant to fool a review are fraud. Fraudulent projects are rejected, and the account can lose its shells and orders and be banned from tty. Hack Club may also pass it on to its own review team. If you think a decision is wrong, ask in #tty on the Hack Club Slack.</p>

<p class="updated">These rules can change. Read the <a href="https://hackclub.gitbook.io/ysws-project-submission-guidelines/BLBRN8LIfoCZhFV6oMNR">YSWS project submission guidelines</a> too, they apply as well. See also the <a href="/privacy">privacy page</a>.</p>`;

const PRIVACY = `<h1>Privacy</h1>
<p class="lede">What tty collects about you, why, and who can see it.</p>

<h2>What we collect</h2>
<p>When you log in, Hack Club Auth sends tty your <strong>name, email, phone number, home address, birthday and verification status</strong>, along with your Slack ID. tty also stores what you add yourself: your projects (name, description, links, screenshot, AI declaration), your orders, your referrals and the Hackatime projects you pick. The chat is not stored, except that it can be mirrored to #tty on Slack when that is switched on.</p>

<h2>Why</h2>
<ul>
<li>To ship prizes to you: name, address and phone.</li>
<li>To check you are eligible: birthday and verification status.</li>
<li>To record approved projects in the Unified YSWS database, Hack Club's shared record of YSWS projects. That record includes your name, email, birthday and address.</li>
</ul>

<h2>Where it is stored</h2>
<p>In tty's Postgres database. Your Hack Club Auth details and your Hackatime token are encrypted before they are stored, with keys that are kept outside the database. The session cookie is signed and httpOnly. Hack Club Auth details are refreshed when you log in, and tty asks you to log in again if they are more than 30 days old.</p>

<h2>Who can see it</h2>
<p>Only tty admins and the reviewers who handle your projects, and only what they need for review and shipping. Other users never see your personal details. The chat shows your Slack display name and a random id, never your Slack ID.</p>

<h2>Hackatime</h2>
<p>When you connect Hackatime, tty stores an encrypted token that lets it read your Hackatime projects and the hours on them for review. Ask for deletion below and the token is removed with the rest of your data.</p>

<h2>Slack</h2>
<p>tty invites you to #tty when you first log in, and a bot sends you a direct message when a reviewer decides on one of your projects. Approved projects can be announced in #tty with your name, the project name and its links.</p>

<h2>Analytics</h2>
<p>tty counts visits with its own small first-party counter, with no cookies and no third-party trackers. It records the page, the site you came from, whether you are on a phone or a computer, the country when the host provides one, whether you are logged in, and the names of a few actions such as starting a login or running a terminal command (the command name only, never what you typed after it). To count unique visitors it keeps a one-way hash of your IP address and browser that changes every day, so it cannot follow you from one day to the next. Your IP address and browser details are never stored. Raw rows are deleted after 30 days and only daily totals remain. If your browser sends Do Not Track or Global Privacy Control, nothing is sent.</p>

<h2>How long we keep it</h2>
<p>For as long as the program runs, so we can ship your orders and answer questions about reviews. Records that went to the Unified YSWS database are kept by Hack Club under its own policy.</p>

<h2>Deleting your data</h2>
<p>Ask in #tty on the Hack Club Slack and an admin will delete your account data from tty. We cannot remove records that Hack Club already holds in the Unified YSWS database, but you can ask Hack Club about those too.</p>

<h2>Hack Club</h2>
<p>tty is run on Hack Club's platform and its data practices follow Hack Club's own. Read the <a href="https://hackclub.com/privacy-and-terms#hack-club-privacy-notice">Hack Club privacy notice</a>.</p>

<p class="updated">See also the <a href="/rules">rules</a>.</p>`;

export function renderLegalPages({ iconVersion, script }) {
  return {
    "rules.html": legalPage({ path: "/rules", title: "Rules", description: "Who can take part in tty, what to build, how review works and how shells are earned.", iconVersion, script, body: RULES }),
    "privacy.html": legalPage({ path: "/privacy", title: "Privacy", description: "What tty collects from Hack Club Auth, why, who can see it and how to ask for deletion.", iconVersion, script, body: PRIVACY }),
  };
}
